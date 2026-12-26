/**
 * YouTube Short upload budget, per channel.
 *
 * Default: 1 upload per channel per day, only on alternate days (at least one
 * full calendar day gap between upload days per channel), with at least 1 hour
 * between uploads on the same channel. Overridable:
 *
 *   NAAT_SHORTS_PER_DAY=1
 *   NAAT_SHORTS_MIN_GAP_HOURS=1
 *   NAAT_SHORTS_ALTERNATE_DAYS=on
 *
 * Note: each Short costs 1600 YouTube quota units.
 *
 *   queue/short-uploads.json
 *   {
 *     "days": {
 *       "2026-11-19": {
 *         "main": [{ "key": "<id>:start", "at": "<ISO timestamp>" }],
 *         "teenage": []
 *       }
 *     }
 *   }
 *
 * Older string entries are still counted; they simply have no gap timestamp.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const BUDGET_PATH = path.join(ROOT, "queue", "short-uploads.json");
const ENV_FILE = "D:/Projects/naat-collection/.env.naat-collection";
const DEFAULT_PER_DAY = 1;
const DEFAULT_GAP_MS = 60 * 60 * 1000;

// Read only the Short-budget overrides from the shared env file. Shell
// environment variables still win; no credentials are touched here.
function fileEnv() {
  try {
    const out = {};
    const text = fs.readFileSync(ENV_FILE, "utf8");
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const match = /^(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      if (
        !["NAAT_SHORTS_PER_DAY", "NAAT_SHORTS_MIN_GAP_HOURS", "NAAT_SHORTS_ALTERNATE_DAYS"].includes(
          match[1],
        )
      )
        continue;
      out[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
    }
    return out;
  } catch {
    return {};
  }
}
const FILE_ENV = fileEnv();

function envValue(key) {
  return process.env[key] !== undefined ? process.env[key] : FILE_ENV[key];
}

function dailyLimit() {
  const raw = envValue("NAAT_SHORTS_PER_DAY");
  if (raw === undefined || String(raw).trim() === "") return DEFAULT_PER_DAY;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_PER_DAY;
}

const PER_DAY = dailyLimit();

function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function yesterday() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function alternateDaysEnabled() {
  const raw = String(envValue("NAAT_SHORTS_ALTERNATE_DAYS") || "on").trim().toLowerCase();
  return !["off", "false", "0", "no"].includes(raw);
}

function minimumGapMs() {
  const raw = envValue("NAAT_SHORTS_MIN_GAP_HOURS");
  if (raw === undefined || String(raw).trim() === "") return DEFAULT_GAP_MS;
  const hours = Number(raw);
  return Number.isFinite(hours) && hours >= 0
    ? Math.floor(hours * 60 * 60 * 1000)
    : DEFAULT_GAP_MS;
}

function read() {
  try {
    const raw = JSON.parse(fs.readFileSync(BUDGET_PATH, "utf-8"));
    if (raw && typeof raw.days === "object" && raw.days !== null) return { days: raw.days };
  } catch {}
  return { days: {} };
}

function normalise(entry) {
  if (typeof entry === "string") return { key: entry, at: null };
  if (entry && typeof entry === "object") {
    return { key: String(entry.key || ""), at: entry.at || null };
  }
  return { key: "", at: null };
}

/** Supports both the old flat array and the newer per-channel day object. */
function dayEntries(dayData, channel) {
  if (!dayData || typeof dayData !== "object") return [];
  if (Array.isArray(dayData)) {
    return channel === "main" ? dayData.map(normalise) : [];
  }
  const raw = dayData[channel] || [];
  return Array.isArray(raw) ? raw.map(normalise) : [];
}

function uploadedToday(channel) {
  return dayEntries(read().days[today()], channel)
    .map((entry) => entry.key)
    .filter(Boolean);
}

function remainingToday(channel) {
  const used = uploadedToday(channel).length;
  if (used >= PER_DAY) return 0;
  if (alternateDayBlocked(channel)) return 0;
  return Math.max(0, PER_DAY - used);
}

/** Most recent calendar day with at least one Short upload for the channel. */
function lastUploadDay(channel, data = read()) {
  const days = Object.keys(data.days).sort();
  for (let i = days.length - 1; i >= 0; i -= 1) {
    if (dayEntries(data.days[days[i]], channel).length > 0) return days[i];
  }
  return null;
}

function alternateDayBlocked(channel) {
  if (!alternateDaysEnabled()) return false;
  const last = lastUploadDay(channel);
  if (!last) return false;
  return last === yesterday();
}

/** Most recent recorded upload on a channel, across today and older days. */
function lastUploadAt(channel) {
  let last = null;
  for (const dayData of Object.values(read().days)) {
    for (const entry of dayEntries(dayData, channel)) {
      const time = Date.parse(entry.at || "");
      if (Number.isFinite(time) && (last === null || time > last)) last = time;
    }
  }
  return last;
}

function formatWait(ms) {
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours}h ${rest}m` : `${rest}m`;
}

function gapRemainingMs(channel) {
  const last = lastUploadAt(channel);
  if (last === null) return 0;
  return Math.max(0, last + minimumGapMs() - Date.now());
}

/** Single gate used by upload-shorts.cjs and custom-short.cjs. */
function postingStatus(channel) {
  const used = uploadedToday(channel).length;
  if (used >= PER_DAY) {
    return { ok: false, kind: "cap", reason: `daily cap reached (${PER_DAY}/day)` };
  }
  if (alternateDayBlocked(channel)) {
    return {
      ok: false,
      kind: "alternate-day",
      reason: "alternate-day cadence — next allowed after one day gap",
    };
  }
  const wait = gapRemainingMs(channel);
  if (wait > 0) {
    const gapHours = Number((minimumGapMs() / 3_600_000).toFixed(1));
    return {
      ok: false,
      kind: "gap",
      waitMs: wait,
      reason: `${gapHours}h gap — next allowed in ${formatWait(wait)}`,
    };
  }
  return { ok: true, kind: null, waitMs: 0 };
}

/** Call only after YouTube really accepted the Short. */
function recordUpload(id, key, channel) {
  const data = read();
  const day = today();
  const rawDay = data.days[day];
  const dayMap = Array.isArray(rawDay)
    ? { main: rawDay.map(normalise) }
    : rawDay && typeof rawDay === "object"
      ? { ...rawDay }
      : {};
  const mark = `${id}:${key}`;
  const ids = dayEntries(dayMap, channel);
  if (!ids.some((entry) => entry.key === mark)) {
    ids.push({ key: mark, at: new Date().toISOString() });
  }
  dayMap[channel] = ids;
  data.days[day] = dayMap;

  const keep = Object.keys(data.days).sort().slice(-30);
  const days = {};
  for (const d of keep) days[d] = data.days[d];
  fs.mkdirSync(path.dirname(BUDGET_PATH), { recursive: true });
  fs.writeFileSync(BUDGET_PATH, JSON.stringify({ days }, null, 2));

  const count = ids.length;
  return { count, limit: PER_DAY, remaining: remainingToday(channel) };
}

module.exports = {
  uploadedToday,
  remainingToday,
  recordUpload,
  minimumGapMs,
  lastUploadAt,
  gapRemainingMs,
  postingStatus,
  lastUploadDay,
  alternateDayBlocked,
  alternateDaysEnabled,
  DAILY_LIMIT: PER_DAY,
  DAILY_LIMITS: { main: PER_DAY, teenage: PER_DAY },
};

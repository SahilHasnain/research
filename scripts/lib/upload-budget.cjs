/**
 * Daily upload budget, per destination channel. Both full-video variants now
 * share the Teenage Voice destination and therefore share that channel's slot.
 *
 *   main     -> 1/day  (NAAT_UPLOADS_PER_DAY)
 *   teenage  -> 1/day  (NAAT_TEEN_UPLOADS_PER_DAY)
 *
 * Cadence: 1 upload per channel per calendar day, and only on alternate days
 * (at least one full calendar day between upload days per channel). The
 * alternate-day gate can be disabled with NAAT_UPLOAD_ALTERNATE_DAYS=off.
 *
 * The legacy main counter is retained for historical uploads only.
 * The day rolls over at local midnight.
 *
 *   queue/uploads.json
 *   { "days": { "2026-11-17": { "main": ["srfRvUhtm2g"], "teenage": [] } } }
 *
 * Recording by video id makes it idempotent: adopting an upload receipt or
 * re-running the wrapper can never consume two slots for one video.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const BUDGET_PATH = path.join(ROOT, "queue", "uploads.json");
const LIMITS_PATH = path.join(ROOT, "queue", "daily-limits.json");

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
  const raw = String(process.env.NAAT_UPLOAD_ALTERNATE_DAYS || "on").trim().toLowerCase();
  return !["off", "false", "0", "no"].includes(raw);
}

/**
 * Optional same-day override written by scripts/daily-maintenance.cjs.
 * During the Shorts phase full uploads can be reduced so quota stays under
 * YouTube's 10,000/day. The date check makes the override expire automatically.
 */
function activeLimits() {
  const limits = {
    main: Number(process.env.NAAT_UPLOADS_PER_DAY || 1),
    teenage: Number(process.env.NAAT_TEEN_UPLOADS_PER_DAY || 1),
  };
  try {
    const override = JSON.parse(fs.readFileSync(LIMITS_PATH, "utf-8"));
    if (override && override.date === today()) {
      if (Number.isFinite(Number(override.main))) limits.main = Number(override.main);
      if (Number.isFinite(Number(override.teenage))) limits.teenage = Number(override.teenage);
    }
  } catch {}
  return limits;
}

const LIMITS = activeLimits();

function read() {
  try {
    const raw = JSON.parse(fs.readFileSync(BUDGET_PATH, "utf-8"));
    if (raw && typeof raw.days === "object" && raw.days !== null) return { days: raw.days };
  } catch {
    // no file yet
  }
  return { days: {} };
}

/** The day's entry can be an array (older single-channel file) or an object. */
function dayEntryFor(day, channel, data = read()) {
  const entry = data.days[day];
  if (!entry) return [];
  if (Array.isArray(entry)) return channel === "main" ? entry : [];
  return entry[channel] || [];
}

function dayEntry(channel, data = read()) {
  return dayEntryFor(today(), channel, data);
}

function uploadedToday(channel = "main") {
  return dayEntry(channel);
}

/** Most recent calendar day with at least one upload for the channel. */
function lastUploadDay(channel = "main", data = read()) {
  const days = Object.keys(data.days).sort();
  for (let i = days.length - 1; i >= 0; i -= 1) {
    if (dayEntryFor(days[i], channel, data).length > 0) return days[i];
  }
  return null;
}

function alternateDayBlocked(channel = "main") {
  if (!alternateDaysEnabled()) return false;
  const last = lastUploadDay(channel);
  if (!last) return false;
  // Uploaded today: daily cap handles it. Uploaded yesterday: alternate-day blocks.
  return last === yesterday();
}

function remainingToday(channel = "main") {
  const limit = LIMITS[channel] || 0;
  const used = dayEntry(channel).length;
  if (used >= limit) return 0;
  if (alternateDayBlocked(channel)) return 0;
  return Math.max(0, limit - used);
}

/** Single gate used by upload callers. */
function postingStatus(channel = "main") {
  const limit = LIMITS[channel] || 0;
  const used = dayEntry(channel).length;
  if (used >= limit) {
    return { ok: false, kind: "cap", reason: `daily cap reached (${limit}/day)` };
  }
  if (alternateDayBlocked(channel)) {
    return {
      ok: false,
      kind: "alternate-day",
      reason: "alternate-day cadence — next allowed after one day gap",
    };
  }
  return { ok: true, kind: null, remaining: Math.max(0, limit - used) };
}

/** Call only after YouTube really accepted the video. Returns the day's totals. */
function recordUpload(id, channel = "main") {
  if (!LIMITS[channel]) throw new Error(`Unknown upload channel "${channel}"`);
  const data = read();
  const day = today();
  const entry = data.days[day];
  const dayMap = Array.isArray(entry) ? { main: entry } : { ...(entry || {}) };
  const ids = dayMap[channel] || [];
  if (!ids.includes(id)) ids.push(id);
  dayMap[channel] = ids;
  data.days[day] = dayMap;

  // keep the last 30 days only
  const keep = Object.keys(data.days).sort().slice(-30);
  const days = {};
  for (const d of keep) days[d] = data.days[d];

  fs.mkdirSync(path.dirname(BUDGET_PATH), { recursive: true });
  fs.writeFileSync(BUDGET_PATH, JSON.stringify({ days }, null, 2));
  return {
    channel,
    count: ids.length,
    limit: LIMITS[channel],
    remaining: remainingToday(channel),
  };
}

module.exports = {
  recordUpload,
  remainingToday,
  uploadedToday,
  postingStatus,
  lastUploadDay,
  alternateDayBlocked,
  alternateDaysEnabled,
  DAILY_LIMITS: LIMITS,
  DAILY_LIMIT: LIMITS.main,
};

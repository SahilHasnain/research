#!/usr/bin/env node
/**
 * Instagram upload queue built from the Shorts we already prepared for YouTube.
 *
 * There is no separate Reel generation here. Candidates are read directly from
 * queue/jobs.json:
 *   - web-ranked customs                -> rank 1 first (set in Customs)
 *   - Shorts with a full-video URL       -> preferred
 *   - other custom Shorts               -> preferred over autos
 *   - auto Shorts (first/last minute)    -> only after customs are exhausted
 *
 * Only main (No Explanation) Shorts are posted to Instagram now. Teenage Shorts
 * stay in the YouTube/local pipeline but are never selected for Instagram.
 * Credentials and caption defaults come from naat-collection's env file:
 *   D:/Projects/naat-collection/.env.naat-collection
 *   INSTAGRAM_USERNAME, INSTAGRAM_PASSWORD, PLAY_STORE_URL, TITLE_PREFIX
 *
 * queue/reels.json keeps only posting history (who was posted, when). Dry runs
 * never write media and never open a browser; posting requires --upload.
 */
const fs = require("fs");
const path = require("path");
const { normalizeShortRank } = require("./short-rank.cjs");
const { updateJob } = require("./queue-store.cjs");

const ROOT = path.join(__dirname, "..", "..");
const JOBS_FILE = path.join(ROOT, "queue", "jobs.json");
const PROGRESS_FILE = path.join(ROOT, "queue", "reels.json");
const SETTINGS_FILE = path.join(ROOT, "queue", "instagram-settings.json");
const ENV_FILE = "D:/Projects/naat-collection/.env.naat-collection";

/** Minimal dotenv loader — no dependency, and values are never logged. */
function loadEnv(file = ENV_FILE) {
  const out = {};
  try {
    const text = fs.readFileSync(file, "utf8");
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      out[match[1]] = value;
    }
  } catch {
    // A missing env file is fine for dry runs; --upload will report it.
  }
  return out;
}

function applyEnv() {
  for (const [key, value] of Object.entries(loadEnv())) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

applyEnv();

function loadJobs() {
  try {
    return JSON.parse(fs.readFileSync(JOBS_FILE, "utf8")).jobs || [];
  } catch {
    return [];
  }
}

function loadProgress() {
  try {
    const raw = JSON.parse(fs.readFileSync(PROGRESS_FILE, "utf8"));
    return { reels: raw.reels || {}, days: raw.days || {} };
  } catch {
    return { reels: {}, days: {} };
  }
}

function saveProgress(progress) {
  fs.mkdirSync(path.dirname(PROGRESS_FILE), { recursive: true });
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
}

function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const DEFAULT_DAILY_LIMIT = 12;
const DEFAULT_MIN_GAP_MS = 2 * 60 * 60 * 1000;

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    return {
      reelsPerDay: Number.isInteger(Number(raw.reelsPerDay)) && Number(raw.reelsPerDay) >= 0
        ? Number(raw.reelsPerDay) : null,
      minGapHours: Number.isFinite(Number(raw.minGapHours)) && Number(raw.minGapHours) >= 0
        ? Number(raw.minGapHours) : null,
      updatedAt: raw.updatedAt || null,
    };
  } catch {
    return { reelsPerDay: null, minGapHours: null, updatedAt: null };
  }
}

function saveSettings({ reelsPerDay, minGapHours }) {
  const cap = Number(reelsPerDay);
  const gap = Number(minGapHours);
  if (!Number.isInteger(cap) || cap < 0 || cap > 100) {
    throw new Error("Daily Reel cap must be a whole number from 0 to 100");
  }
  if (!Number.isFinite(gap) || gap < 0 || gap > 168) {
    throw new Error("Minimum gap must be between 0 and 168 hours");
  }
  const settings = { reelsPerDay: cap, minGapHours: gap, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  return settings;
}

function dailyLimit() {
  const settings = loadSettings();
  if (settings.reelsPerDay !== null) return settings.reelsPerDay;
  const raw = process.env.NAAT_REELS_PER_DAY;
  // An explicit 0 is valid and disables posting (used for safe no-op tests).
  // Only unset/empty/invalid values fall back to the default cap.
  if (raw === undefined || String(raw).trim() === "") return DEFAULT_DAILY_LIMIT;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_DAILY_LIMIT;
}

function minimumGapMs() {
  const settings = loadSettings();
  if (settings.minGapHours !== null) return Math.floor(settings.minGapHours * 60 * 60 * 1000);
  const raw = process.env.NAAT_INSTAGRAM_MIN_GAP_HOURS;
  if (raw === undefined || String(raw).trim() === "") return DEFAULT_MIN_GAP_MS;
  const hours = Number(raw);
  return Number.isFinite(hours) && hours >= 0
    ? Math.floor(hours * 60 * 60 * 1000)
    : DEFAULT_MIN_GAP_MS;
}

function lastUploadAt() {
  const times = Object.values(loadProgress().reels || {})
    .map((record) => Date.parse(record.uploadedAt || ""))
    .filter((value) => Number.isFinite(value));
  return times.length ? Math.max(...times) : null;
}

function formatWait(ms) {
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours}h ${rest}m` : `${rest}m`;
}

/** Milliseconds left before the minimum gap allows another post. */
function gapRemainingMs() {
  const last = lastUploadAt();
  if (last === null) return 0;
  return Math.max(0, last + minimumGapMs() - Date.now());
}

/** Single gate used by the scheduler, bot, and status output. */
function postingStatus() {
  const postedToday = uploadedToday().length;
  const limit = dailyLimit();
  if (postedToday >= limit) {
    return { ok: false, reason: `daily cap reached (${limit}/day)` };
  }
  const wait = gapRemainingMs();
  if (wait > 0) {
    const gapHours = Number((minimumGapMs() / 3_600_000).toFixed(1));
    return { ok: false, reason: `${gapHours}h gap — next allowed in ${formatWait(wait)}` };
  }
  return { ok: true };
}

function uploadedToday() {
  const progress = loadProgress();
  const day = today();
  return (progress.days[day] || []).filter((key) => !progress.reels?.[key]?.forced);
}

function remainingToday() {
  return Math.max(0, dailyLimit() - uploadedToday().length);
}

/** Build the caption from the same env values the rest of the project uses. */
function captionFor(short) {
  const prefix = (process.env.TITLE_PREFIX || "").trim();
  // Custom titles already carry their own [No Explanation] / [Teenage Voice]
  // brand; auto Shorts use the plain job title, so add the right one here.
  const brandPrefix = short.channel === "teenage" ? "[Teenage Voice]" : prefix || "[No Explanation]";
  let title = short.instagramTitle || short.title || short.jobTitle || "";
  if (short.instagramTitle) title = title.replace(/^\[No Explanation\]\s*/i, "");
  if (brandPrefix && !title.startsWith(brandPrefix)) title = `${brandPrefix} ${title}`;
  const full = (short.fullVideoUrl || "").trim();
  const store = (process.env.PLAY_STORE_URL || "").trim();
  const cta =
    process.env.NAAT_REEL_CTA ||
    "Listen to 2700+ naats without explanation in the app";
  const brand = short.channel === "teenage" ? "#teenagevoice" : "#fullnaat";
  // Link order: full video FIRST, app SECOND.
  const lines = [title, "", `🎧 ${cta} 👇`];
  if (full) lines.push(`Full naat: ${full}`);
  if (store) lines.push(`App: ${store}`);
  lines.push("", `#naat #islamic #nasheed #owaisrazaqadri ${brand}`);
  return lines.join("\n");
}

/**
 * Every existing YouTube Short, normalised to one shape. Web-priority customs
 * are marked here; selectShorts() applies the full ranking.
 */
function collectShorts({ jobId, channel } = {}) {
  const items = [];
  for (const job of loadJobs()) {
    if (jobId && job.id !== jobId) continue;
    const jobTitle = job.title || job.id;

    const add = (options) => {
      if (!options.file || !fs.existsSync(options.file)) return;
      const stat = fs.statSync(options.file);
      items.push({
        key: options.key,
        jobId: job.id,
        jobTitle,
        channel: options.channel,
        type: options.type,
        label: options.label,
        title: options.title || jobTitle,
        instagramTitle: options.instagramTitle || "",
        file: path.relative(ROOT, options.file).replace(/\\/g, "/"),
        modified: stat.mtime.toISOString(),
        youtubeUrl: options.youtubeUrl || null,
        youtubeUploaded: Boolean(options.youtubeUrl),
        fullVideoUrl: options.fullVideoUrl || null,
        shortRank: options.shortRank ?? null,
        priorityShort: Boolean(options.shortRank || options.priorityShort),
      });
    };

    (job.customShorts || []).forEach((custom, index) => {
      const ch = custom.channel === "teenage" ? "teenage" : "main";
      if (channel && ch !== channel) return;
      add({
        key: `${job.id}:custom-${index + 1}`,
        channel: ch,
        type: "custom",
        label: custom.range ? `Custom ${custom.range}` : "Custom clip",
        title: custom.title || jobTitle,
        instagramTitle: custom.instagramTitle || "",
        file: custom.file,
        youtubeUrl: custom.url || null,
        fullVideoUrl: ch === "teenage" ? job.teenYoutubeUrl : job.youtubeUrl,
        shortRank: normalizeShortRank(custom.shortRank, custom.priorityShort),
        priorityShort: Boolean(custom.priorityShort),
      });
    });

    const autos = [
      ["main", "First minute", job.shortStartPath, "start"],
      ["main", "Last minute", job.shortEndPath, "end"],
      ["teenage", "First minute", job.teenShortStartPath, "start"],
      ["teenage", "Last minute", job.teenShortEndPath, "end"],
    ];
    for (const [ch, label, file, part] of autos) {
      if (channel && ch !== channel) continue;
      add({
        key: `${job.id}:${ch}-${part}`,
        channel: ch,
        type: "auto",
        label,
        title: jobTitle,
        file,
        youtubeUrl: job.shortUploads?.[`${ch}-${part}`]?.url || null,
        fullVideoUrl: ch === "teenage" ? job.teenYoutubeUrl : job.youtubeUrl,
      });
    }
  }
  return items;
}

/**
 * Candidates for dry run / upload.
 *
 * Ranking: web rank (1 = highest), then Shorts with a full-video YouTube URL,
 * then customs over autos, then newest file. A rank is cleared once the Short
 * has been uploaded to YouTube or posted to Instagram.
 */
function selectShorts({
  jobId,
  channel,
  count = 2,
  force = false,
  key,
} = {}) {
  const progress = loadProgress();
  // Instagram is main-only from now on; teenage Shorts stay YouTube/local only.
  let items = collectShorts({ jobId, channel }).filter((item) => item.channel === "main");
  if (key) items = items.filter((item) => item.key === key);
  if (!force) items = items.filter((item) => !progress.reels[item.key]?.uploadedAt);

  for (const item of items) {
    const done =
      item.type === "custom" &&
      (item.youtubeUploaded || Boolean(progress.reels[item.key]?.uploadedAt));
    if (done && item.shortRank !== null) {
      clearRankForCustomKey(item.key);
      item.shortRank = null;
    }
    item.rankActive = item.shortRank !== null;
    item.priorityActive = item.rankActive; // legacy alias
  }
  const rank = (item) => [
    item.rankActive ? 0 : 1,
    item.rankActive ? item.shortRank : Number.POSITIVE_INFINITY,
    item.fullVideoUrl ? 0 : 1,
    item.type === "custom" ? 0 : 1,
  ];
  items.sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    for (let i = 0; i < left.length; i += 1) {
      if (left[i] !== right[i]) return left[i] - right[i];
    }
    return String(b.modified).localeCompare(String(a.modified));
  });
  return items.slice(0, Math.max(1, Number(count) || 2));
}

/** Remove the web rank once a custom Short is done on either platform. */
function clearRankForCustomKey(key) {
  const match = /^(.+):custom-(\d+)$/.exec(String(key || ""));
  if (!match) return;
  const index = Number(match[2]) - 1;
  try {
    updateJob(match[1], (job) => {
      const custom = job?.customShorts?.[index];
      if (!custom) return null;
      const hadRank =
        custom.shortRank != null ||
        custom.rankSetAt ||
        custom.priorityShort ||
        custom.prioritySetAt;
      if (!hadRank) return null;
      delete custom.shortRank;
      delete custom.rankSetAt;
      delete custom.priorityShort;
      delete custom.prioritySetAt;
      job.updatedAt = new Date().toISOString();
      return true;
    });
  } catch (err) {
    console.error(`Cannot clear rank for ${key}: ${err.message}`);
  }
}

/** Only called after Instagram confirms the post. Idempotent per key. */
function recordUpload(short, { force = false } = {}) {
  const progress = loadProgress();
  const day = today();
  const ids = progress.days[day] || [];
  const forced = Boolean(force);
  if (!forced && !ids.includes(short.key)) ids.push(short.key);
  // Forced uploads bypass the daily cap and minimum gap, but they still count
  // as the last post so auto uploads respect the gap after them.
  if (forced) progress.days[day] = ids.filter((key) => key !== short.key);
  else progress.days[day] = ids;

  const keep = Object.keys(progress.days).sort().slice(-30);
  const days = {};
  for (const d of keep) days[d] = progress.days[d];
  progress.days = days;

  const { modified, youtubeUrl, shortRank, rankActive, priorityShort, priorityActive, ...stored } = short;
  progress.reels[short.key] = {
    ...stored,
    caption: captionFor(short),
    uploadedAt: new Date().toISOString(),
    ...(forced ? { forced: true } : {}),
  };
  saveProgress(progress);
  clearRankForCustomKey(short.key);
  const counted = (progress.days[day] || []).filter((key) => !progress.reels?.[key]?.forced);
  return {
    key: short.key,
    forced,
    count: counted.length,
    limit: dailyLimit(),
    remaining: Math.max(0, dailyLimit() - counted.length),
    nextAllowedAt: new Date(Date.now() + minimumGapMs()).toISOString(),
  };
}

function postedRecords() {
  return Object.values(loadProgress().reels).sort((a, b) =>
    String(b.uploadedAt).localeCompare(String(a.uploadedAt)),
  );
}

module.exports = {
  ROOT,
  ENV_FILE,
  loadEnv,
  applyEnv,
  loadJobs,
  loadProgress,
  saveProgress,
  dailyLimit,
  minimumGapMs,
  lastUploadAt,
  gapRemainingMs,
  postingStatus,
  uploadedToday,
  remainingToday,
  loadSettings,
  saveSettings,
  SETTINGS_FILE,
  captionFor,
  collectShorts,
  selectShorts,
  clearRankForCustomKey,
  recordUpload,
  postedRecords,
};

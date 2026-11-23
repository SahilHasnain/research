#!/usr/bin/env node
/**
 * Instagram upload queue built from the Shorts we already prepared for YouTube.
 *
 * There is no separate Reel generation here. Candidates are read directly from
 * queue/jobs.json:
 *   - custom Shorts (job.customShorts)   -> always preferred
 *   - auto Shorts (first/last minute)    -> only after customs are exhausted
 *
 * Both main and teenage Shorts are posted to the SAME Instagram account.
 * Credentials and caption defaults come from naat-collection's env file:
 *   D:/Projects/naat-collection/.env.naat-collection
 *   INSTAGRAM_USERNAME, INSTAGRAM_PASSWORD, PLAY_STORE_URL, TITLE_PREFIX
 *
 * queue/reels.json keeps only posting history (who was posted, when). Dry runs
 * never write media and never open a browser; posting requires --upload.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const JOBS_FILE = path.join(ROOT, "queue", "jobs.json");
const PROGRESS_FILE = path.join(ROOT, "queue", "reels.json");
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

function dailyLimit() {
  const raw = process.env.NAAT_REELS_PER_DAY;
  // An explicit 0 is valid and disables posting (used for safe no-op tests).
  // Only unset/empty/invalid values fall back to the default cap of 4.
  if (raw === undefined || String(raw).trim() === "") return 4;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 4;
}

function uploadedToday() {
  return loadProgress().days[today()] || [];
}

function remainingToday() {
  return Math.max(0, dailyLimit() - uploadedToday().length);
}

/** Build the caption from the same env values the rest of the project uses. */
function captionFor(short) {
  const prefix = (process.env.TITLE_PREFIX || "").trim();
  // Custom titles already carry their own [No Explanation] / [Teenage Voice]
  // brand; auto Shorts use the plain job title, so add the right one here.
  const brandPrefix = short.channel === "teenage" ? "[Teenage Voice]" : prefix;
  let title = short.title || short.jobTitle || "";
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
 * Every existing YouTube Short, normalised to one shape. Custom clips come
 * first in the returned order; the caller can then choose how many it wants.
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
        file: path.relative(ROOT, options.file).replace(/\\/g, "/"),
        modified: stat.mtime.toISOString(),
        youtubeUrl: options.youtubeUrl || null,
        fullVideoUrl: options.fullVideoUrl || null,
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
        file: custom.file,
        youtubeUrl: custom.url || null,
        fullVideoUrl: ch === "teenage" ? job.teenYoutubeUrl : job.youtubeUrl,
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
 * Candidates for dry run / upload. Custom Shorts always sort before auto ones;
 * within each group the newest file wins. Already-posted keys are skipped.
 */
function selectShorts({
  jobId,
  channel,
  count = 2,
  force = false,
  key,
} = {}) {
  const progress = loadProgress();
  let items = collectShorts({ jobId, channel });
  if (key) items = items.filter((item) => item.key === key);
  if (!force) items = items.filter((item) => !progress.reels[item.key]?.uploadedAt);
  items.sort((a, b) => {
    if (a.type !== b.type) return a.type === "custom" ? -1 : 1;
    return String(b.modified).localeCompare(String(a.modified));
  });
  return items.slice(0, Math.max(1, Number(count) || 2));
}

/** Only called after Instagram confirms the post. Idempotent per key. */
function recordUpload(short) {
  const progress = loadProgress();
  const day = today();
  const ids = progress.days[day] || [];
  if (!ids.includes(short.key)) ids.push(short.key);
  progress.days[day] = ids;

  const keep = Object.keys(progress.days).sort().slice(-30);
  const days = {};
  for (const d of keep) days[d] = progress.days[d];
  progress.days = days;

  const { modified, youtubeUrl, ...stored } = short;
  progress.reels[short.key] = {
    ...stored,
    caption: captionFor(short),
    uploadedAt: new Date().toISOString(),
  };
  saveProgress(progress);
  return { key: short.key, count: ids.length, limit: dailyLimit(), remaining: remainingToday() };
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
  uploadedToday,
  remainingToday,
  captionFor,
  collectShorts,
  selectShorts,
  recordUpload,
  postedRecords,
};

/**
 * Text + budget for the comment we leave on our OWN teenage-channel upload,
 * pointing back at the main "[No Explanation]" video.
 *
 * This comment is posted by the main channel via yt/comment-external.cjs (the
 * teenage video is "external" from the main channel's point of view). Like the
 * source-video comment, every phrasing quotes the naat title, rotates, and
 * contains exactly one link so repeated comments never look identical/spammy.
 *
 * Jobs with no main upload (no explanation segments detected) have no target —
 * the wrapper marks those as skipped instead of posting a dead link.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const COUNTER_PATH = path.join(ROOT, "queue", "teen-comments.json");
const DAILY_LIMIT = Number(process.env.NAAT_TEEN_COMMENTS_PER_DAY || 3);

const TEMPLATES = [
  (title, url) =>
    `The original version of "${title}" without the teenage voice is here: ${url}`,
  (title, url) =>
    `Prefer the regular voice? The original no-explanation naat "${title}" is at: ${url}`,
  (title, url) =>
    `This is the teenage-voice version. For the original "[No Explanation]" cut of "${title}", see: ${url}`,
  (title, url) =>
    `Original naat-only version of "${title}" (no explanation, regular voice): ${url}`,
];

function hash(text) {
  let h = 0;
  for (const ch of String(text)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

function displayTitle(job) {
  return String(job.title || job.id)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(4K|8K|HD)\s+/i, "")
    .slice(0, 90);
}

function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function readCounter() {
  try {
    const raw = JSON.parse(fs.readFileSync(COUNTER_PATH, "utf-8"));
    if (raw && typeof raw.days === "object" && raw.days !== null) {
      return { days: raw.days, lastTemplate: Number.isInteger(raw.lastTemplate) ? raw.lastTemplate : null };
    }
    return { days: raw || {}, lastTemplate: null };
  } catch {
    return { days: {}, lastTemplate: null };
  }
}

function remainingToday() {
  const counter = readCounter();
  return Math.max(0, DAILY_LIMIT - Number(counter.days[today()] || 0));
}

/** Stable per job, but advanced when it would repeat the previous phrasing. */
function pickTemplate(job) {
  const count = TEMPLATES.length;
  let index = hash(job.id) % count;
  const { lastTemplate } = readCounter();
  if (lastTemplate !== null && lastTemplate === index && count > 1) index = (index + 1) % count;
  return index;
}

function buildTeenComment(job, url) {
  return TEMPLATES[pickTemplate(job)](displayTitle(job), url);
}

/** Call only after a comment was really created. Returns the new remaining count. */
function recordComment(templateIndex = null) {
  const counter = readCounter();
  const day = today();
  counter.days[day] = Number(counter.days[day] || 0) + 1;
  if (Number.isInteger(templateIndex)) counter.lastTemplate = templateIndex;

  const keep = Object.keys(counter.days).sort().slice(-30);
  const days = {};
  for (const d of keep) days[d] = counter.days[d];

  fs.mkdirSync(path.dirname(COUNTER_PATH), { recursive: true });
  fs.writeFileSync(COUNTER_PATH, JSON.stringify({ days, lastTemplate: counter.lastTemplate }, null, 2));
  return Math.max(0, DAILY_LIMIT - counter.days[day]);
}

module.exports = { buildTeenComment, pickTemplate, remainingToday, recordComment, DAILY_LIMIT };

/**
 * Daily budget and mode for upload-time YouTube comments posted by
 * yt/upload-video.cjs (--comment).
 *
 * Modes (NAAT_UPLOAD_COMMENT_MODE):
 *   on   - full uploads get the app/Play Store comment, Shorts get the
 *          full-video link comment (default, subject to daily cap)
 *   app  - only the app/Play Store comment (full uploads only)
 *   full - only the full-video link comment (Shorts/custom Shorts)
 *   off  - no upload-time comments
 *
 * NAAT_UPLOAD_COMMENTS_PER_DAY limits how many upload-time comments are posted
 * per calendar day across all channels/types (default: 1). Set 0 to disable.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const COUNTER_PATH = path.join(ROOT, "queue", "upload-comments.json");
const DEFAULT_LIMIT = 1;

function mode() {
  const raw = String(process.env.NAAT_UPLOAD_COMMENT_MODE || "on").trim().toLowerCase();
  if (["off", "false", "0", "no"].includes(raw)) return "off";
  if (["app", "full", "on"].includes(raw)) return raw;
  return "on";
}

function dailyLimit() {
  const raw = process.env.NAAT_UPLOAD_COMMENTS_PER_DAY;
  if (raw === undefined || String(raw).trim() === "") return DEFAULT_LIMIT;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_LIMIT;
}

function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function readCounter() {
  try {
    const raw = JSON.parse(fs.readFileSync(COUNTER_PATH, "utf-8"));
    if (raw && typeof raw.days === "object" && raw.days !== null) return { days: raw.days };
  } catch {}
  return { days: {} };
}

function usedToday() {
  const counter = readCounter();
  return Number(counter.days[today()] || 0);
}

function remainingToday() {
  return Math.max(0, dailyLimit() - usedToday());
}

function shouldPostComment({ hasFullVideoUrl = false } = {}) {
  const m = mode();
  if (m === "off") return { ok: false, reason: "upload comments disabled (NAAT_UPLOAD_COMMENT_MODE=off)" };
  const limit = dailyLimit();
  if (limit <= 0) return { ok: false, reason: "upload comments disabled (NAAT_UPLOAD_COMMENTS_PER_DAY=0)" };
  if (hasFullVideoUrl && m === "app") {
    return { ok: false, reason: "upload comment mode is app-only; Short full-video comment skipped" };
  }
  if (!hasFullVideoUrl && m === "full") {
    return { ok: false, reason: "upload comment mode is full-only; app comment skipped" };
  }
  if (remainingToday() <= 0) {
    return { ok: false, reason: `daily upload-comment cap reached (${limit}/day)` };
  }
  return { ok: true };
}

/** Call only after a comment was actually posted. */
function recordComment() {
  const counter = readCounter();
  const day = today();
  counter.days[day] = Number(counter.days[day] || 0) + 1;

  const keep = Object.keys(counter.days).sort().slice(-30);
  const days = {};
  for (const d of keep) days[d] = counter.days[d];

  fs.mkdirSync(path.dirname(COUNTER_PATH), { recursive: true });
  fs.writeFileSync(COUNTER_PATH, JSON.stringify({ days }, null, 2));
  return Math.max(0, dailyLimit() - counter.days[day]);
}

module.exports = {
  mode,
  dailyLimit,
  remainingToday,
  usedToday,
  shouldPostComment,
  recordComment,
};

#!/usr/bin/env node
/**
 * Comment on our OWN teenage-channel upload with a link to the main
 * "[No Explanation]" version.
 *
 * The comment is posted by the MAIN channel through yt/comment-external.cjs —
 * the teenage video lives on a different channel, so the "never comment on our
 * own video" guard there does not apply, and its duplicate check keeps us from
 * posting a second top-level comment if a run crashes mid-way.
 *
 * Usage:
 *   node scripts/comment-teen-video.cjs <id> [--dry-run] [--force]
 *
 * Status written back into queue/jobs.json:
 *   commented  -> teenCommentId / teenCommentUrl / teenCommentedAt
 *   skipped    -> teenCommentSkipReason (no main upload, already commented, etc.)
 *   pending    -> teenCommentError (network/quota — retried on a later run)
 *
 * --dry-run prints the exact comment and posts nothing.
 * --force ignores the daily budget and the "already commented" state.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  buildTeenComment,
  pickTemplate,
  remainingToday,
  recordComment,
  DAILY_LIMIT,
} = require("./lib/teen-comment.cjs");

const ROOT = path.join(__dirname, "..");
const QUEUE_PATH = path.join(ROOT, "queue", "jobs.json");
const COMMENT_DIR = path.join(ROOT, "yt", "queue-comments");
const COMMENTER = path.join(ROOT, "yt", "comment-external.cjs");
const NAAT_MODULES = "D:/Projects/naat-collection/node_modules";

const has = (name) => process.argv.includes(name);
const jobId = process.argv[2];
const DRY_RUN = has("--dry-run");
const FORCE = has("--force");

if (!jobId) {
  console.error("Usage: comment-teen-video.cjs <id> [--dry-run] [--force]");
  process.exit(1);
}

function load() {
  return JSON.parse(fs.readFileSync(QUEUE_PATH, "utf-8"));
}
function save(data) {
  fs.writeFileSync(QUEUE_PATH, JSON.stringify(data, null, 2));
}
function stamp(id, extra) {
  const data = load();
  const job = data.jobs.find((j) => j.id === id);
  if (job) Object.assign(job, extra, { updatedAt: new Date().toISOString() });
  save(data);
}

function videoIdFromUrl(url) {
  const m = String(url || "").match(/(?:youtu\.be\/|v=)([\w-]{11})/);
  return m ? m[1] : null;
}

const data = load();
const job = data.jobs.find((j) => j.id === jobId);
if (!job) throw new Error(`No job ${jobId} in queue/jobs.json`);
if (!job.teenYoutubeUrl && !DRY_RUN) throw new Error(`${jobId} has no teenage upload yet — nothing to comment on`);

// Link the Teenage Voice version to the no-explanation version on the same channel.
const noExplanationUrl = job.teenNoExplanationYoutubeUrl || job.youtubeUrl;
if (!noExplanationUrl) {
  stamp(job.id, {
    teenCommentStatus: "skipped",
    teenCommentSkipReason: "noNoExplanationUpload — no [No Explanation] version exists for this job",
    teenCommentError: undefined,
    teenCommentNote: undefined,
  });
  console.log(`[${job.id}] no no-explanation upload — teenage link-back comment skipped`);
  process.exit(0);
}

const teenVideoId = job.teenYoutubeVideoId || videoIdFromUrl(job.teenYoutubeUrl);
if (!teenVideoId && !DRY_RUN) throw new Error(`${jobId} has no parseable teenage video id`);

if (job.teenCommentStatus === "commented" && !FORCE) {
  console.log(`${job.id} already commented on the teenage video: ${job.teenCommentUrl}`);
  console.log("Use --force to comment again.");
  process.exit(0);
}

const mainUrl = noExplanationUrl;
const templateIndex = pickTemplate(job);
const text = buildTeenComment(job, mainUrl);
console.log(`[${job.id}] teenage comment for "${job.title}"`);
console.log(`  target : ${job.teenYoutubeUrl}`);
console.log(`  link   : ${mainUrl}`);
console.log(`  text   : ${text}`);
console.log(`  budget : ${remainingToday()}/${DAILY_LIMIT} comments left today`);

if (DRY_RUN) {
  console.log(`[${job.id}] dry run — nothing posted`);
  process.exit(0);
}

if (remainingToday() <= 0 && !FORCE) {
  stamp(job.id, {
    teenCommentStatus: "pending",
    teenCommentNote: `daily cap reached (${DAILY_LIMIT}/day) — retries on a later run`,
  });
  console.log(`[${job.id}] daily teenage-comment budget used up — deferred`);
  process.exit(0);
}

fs.mkdirSync(COMMENT_DIR, { recursive: true });
const receiptPath = path.join(COMMENT_DIR, `${job.id}-teen-comment-result.json`);
if (fs.existsSync(receiptPath)) fs.unlinkSync(receiptPath);

const env = {
  ...process.env,
  NODE_PATH: [process.env.NODE_PATH, NAAT_MODULES].filter(Boolean).join(path.delimiter),
};

const run = spawnSync(
  process.execPath,
  [
    COMMENTER,
    "--video", teenVideoId || "<unknown>",
    "--text", text,
    "--channel", "main",
    "--receipt", receiptPath,
    "--confirm",
  ],
  { stdio: "inherit", env, cwd: ROOT, timeout: 5 * 60 * 1000 },
);

let receipt = null;
try {
  receipt = JSON.parse(fs.readFileSync(receiptPath, "utf-8"));
} catch {}

if (receipt?.status === "commented") {
  const left = recordComment(templateIndex);
  stamp(job.id, {
    teenCommentStatus: "commented",
    teenCommentId: receipt.commentId,
    teenCommentUrl: receipt.url,
    teenCommentedAt: receipt.at,
    teenCommentReceipt: receiptPath,
    teenCommentError: undefined,
    teenCommentSkipReason: undefined,
    teenCommentNote: undefined,
  });
  console.log(`[${job.id}] teenage comment posted -> ${receipt.url} (${left} left today)`);
  process.exit(0);
}

if (receipt?.status === "skipped" || run.status === 2) {
  const reason = receipt?.reason || "not allowed to comment";
  stamp(job.id, {
    teenCommentStatus: "skipped",
    teenCommentSkipReason: reason,
    teenCommentId: receipt?.commentId || undefined,
    teenCommentNote: undefined,
  });
  console.log(`[${job.id}] teenage comment skipped: ${reason}`);
  process.exit(0);
}

const error =
  run.error?.message ||
  `commenter exited with ${run.status === null ? `signal ${run.signal}` : `code ${run.status}`}`;
stamp(job.id, {
  teenCommentStatus: "pending",
  teenCommentError: error,
  teenCommentNote: undefined,
});
console.error(`[${job.id}] teenage comment failed: ${error} — will retry on a later run`);
process.exit(1);

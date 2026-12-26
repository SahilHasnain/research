#!/usr/bin/env node
/**
 * Simple job queue for the naat clip pipeline.
 *
 * Usage:
 *   node scripts/queue.cjs add <youtube-url>
 *   node scripts/queue.cjs playlist <playlist-id|url>   # set the feeding playlist
 *   node scripts/queue.cjs playlist sync               # import now
 *   node scripts/queue.cjs playlist status|off
 *   node scripts/queue.cjs reprocess all|<id> [id...]   # rebuild with new model
 *   node scripts/queue.cjs reprocess status
 *   node scripts/queue.cjs shorts all|<id...> [--force]  # build/rebuild local 60s Shorts
 *   node scripts/queue.cjs list
 *   node scripts/queue.cjs set <id> <status> [extra json]
 */
const fs = require("fs");
const path = require("path");
const { setPlaylist, currentPlaylist, syncPlaylist } = require("./lib/playlist.cjs");

const QUEUE_PATH = path.join(__dirname, "..", "queue", "jobs.json");

function load() {
  try {
    return JSON.parse(fs.readFileSync(QUEUE_PATH, "utf-8"));
  } catch {
    return { jobs: [] };
  }
}

function save(data) {
  fs.mkdirSync(path.dirname(QUEUE_PATH), { recursive: true });
  fs.writeFileSync(QUEUE_PATH, JSON.stringify(data, null, 2));
}

function videoIdFromUrl(url) {
  const m = url.match(/(?:youtu\.be\/|v=)([\w-]{11})/);
  if (!m) throw new Error(`Cannot parse YouTube id from: ${url}`);
  return m[1];
}

function truncate(s, n = 70) {
  const text = String(s || "").replace(/\s+/g, " ");
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

const [cmd, ...rest] = process.argv.slice(2);
const data = load();

if (cmd === "add") {
  const url = rest[0];
  if (!url) throw new Error("Usage: queue.cjs add <url>");
  const id = videoIdFromUrl(url);
  if (data.jobs.some((j) => j.id === id)) {
    console.log(`Already queued: ${id} (${data.jobs.find((j) => j.id === id).status})`);
    process.exit(0);
  }
  data.jobs.push({
    id,
    url,
    status: "pending",
    addedAt: new Date().toISOString(),
  });
  save(data);
  console.log(`Queued ${id} — ${data.jobs.length} job(s) total`);
} else if (cmd === "playlist") {
  const action = rest[0];
  if (action === "sync") {
    const r = syncPlaylist();
    if (!r.enabled) {
      console.log("No playlist configured — use: queue.cjs playlist <id|url>");
    } else {
      console.log(
        `Playlist ${r.playlistId}: ${r.total} entries, ${r.added.length} queued, ${r.skipped} skipped/unavailable.`,
      );
      if (r.added.length) console.log(`Added: ${r.added.join(", ")}`);
    }
  } else if (action === "status" || !action) {
    const id = currentPlaylist();
    console.log(id ? `Playlist: ${id}  (auto-synced on every queue run)` : "No playlist configured.");
  } else {
    const id = setPlaylist(action);
    console.log(id ? `Playlist set to ${id} — will auto-sync on every queue run.` : "Playlist sync disabled.");
  }
} else if (cmd === "reprocess") {
  const { prepare, loadList } = require("./lib/reprocess.cjs");
  const action = rest[0];
  if (action === "status" || !action) {
    const ids = loadList().ids;
    console.log(
      ids.length
        ? `Reprocess pending (${ids.length}): ${ids.join(", ")}\nRun: node scripts/process-queue.cjs --reprocess --no-playlist-sync`
        : "No jobs queued for reprocessing.",
    );
  } else if (action === "all") {
    const ids = data.jobs
      .filter((j) => j.status === "done" && (j.youtubeUrl || j.teenYoutubeUrl))
      .map((j) => j.id);
    const picked = prepare(ids);
    console.log(`\nQueued ${picked.length} job(s) for LOCAL reprocessing (no uploads/comments).`);
    console.log("Run: node scripts/process-queue.cjs --reprocess --no-playlist-sync");
  } else {
    const picked = prepare(rest);
    console.log(`\nQueued ${picked.length} job(s) for LOCAL reprocessing (no uploads/comments).`);
    console.log("Run: node scripts/process-queue.cjs --reprocess --no-playlist-sync");
  }
} else if (cmd === "shorts") {
  // Build the two 60s vertical Shorts for jobs that already have local videos
  // (e.g. jobs reprocessed before short generation was added to the pipeline).
  // --force rebuilds existing files so the branded top strip can be added later.
  const { buildShorts } = require("./lib/shorts.cjs");
  const force = rest.includes("--force");
  const args = rest.filter((a) => !a.startsWith("--"));
  const targets =
    args[0] === "all" || !args.length
      ? data.jobs.filter((j) => j.videoOutput || j.teenVideoOutput)
      : args.map((id) => data.jobs.find((j) => j.id === id)).filter(Boolean);
  for (const job of targets) {
    const extra = {};
    for (const [videoField, pair] of [
      ["videoOutput", { start: "shortStartPath", end: "shortEndPath", band: "main" }],
      ["teenVideoOutput", { start: "teenShortStartPath", end: "teenShortEndPath", band: "teenage" }],
    ]) {
      if (!job[videoField]) continue;
      try {
        const paths = buildShorts(job[videoField], { band: pair.band, force });
        extra[pair.start] = paths.start;
        extra[pair.end] = paths.end;
      } catch (err) {
        console.warn(`[${job.id}] ${videoField}: ${err.message}`);
      }
    }
    if (Object.keys(extra).length) {
      job.shortStartPath = extra.shortStartPath || job.shortStartPath;
      job.shortEndPath = extra.shortEndPath || job.shortEndPath;
      job.teenShortStartPath = extra.teenShortStartPath || job.teenShortStartPath;
      job.teenShortEndPath = extra.teenShortEndPath || job.teenShortEndPath;
      job.updatedAt = new Date().toISOString();
    }
  }
  fs.writeFileSync(QUEUE_PATH, JSON.stringify(data, null, 2));
  console.log(`Shorts built/verified for ${targets.length} job(s).${force ? " (rebuilt with band)" : ""}`);
} else if (cmd === "list") {
  for (const j of data.jobs) {
    const where = j.youtubeUrl || j.videoOutput || j.output || "";
    const note = j.uploadError
      ? `  [upload pending: ${truncate(j.uploadError)}]`
      : j.error
        ? `  [error: ${truncate(j.error)}]`
        : j.pipelineError
          ? `  [error: ${truncate(j.pipelineError)}]`
          : "";
    const comment =
      j.sourceCommentStatus === "commented"
        ? "  [commented]"
        : j.sourceCommentStatus === "skipped"
          ? `  [comment skipped: ${truncate(j.sourceCommentSkipReason)}]`
          : j.sourceCommentStatus === "pending"
            ? `  [comment pending: ${truncate(j.sourceCommentError || j.sourceCommentNote || "queued")}]`
            : "";
    const teen = j.teenYoutubeUrl
      ? `  [teen: ${j.teenYoutubeUrl}]`
      : j.teenUploadError
        ? `  [teen pending: ${truncate(j.teenUploadError)}]`
        : j.teenVideoOutput
          ? "  [teen: video ready]"
          : "";
    const teenComment =
      j.teenCommentStatus === "commented"
        ? "  [teen comment: linked]"
        : j.teenCommentStatus === "skipped"
          ? `  [teen comment skipped: ${truncate(j.teenCommentSkipReason)}]`
          : j.teenCommentStatus === "pending"
            ? `  [teen comment pending: ${truncate(j.teenCommentError || j.teenCommentNote || "queued")}]`
            : "";
    console.log(
      `${j.id}  ${j.status.padEnd(10)}  ${where}${note}${comment}${teen}${teenComment}  ${j.addedAt}`,
    );
  }
  const { postingStatus: uploadStatus, DAILY_LIMITS } = require("./lib/upload-budget.cjs");
  const { remainingToday: commentsLeft, DAILY_LIMIT: commentCap } = require("./lib/source-comment.cjs");
  const fmtUpload = (ch) => {
    const s = uploadStatus(ch);
    return s.ok ? `${DAILY_LIMITS[ch] - (s.remaining || 0)}/${DAILY_LIMITS[ch]} ready` : s.reason;
  };
  console.log(
    `\nuploads: main ${fmtUpload("main")}, teenage ${fmtUpload("teenage")}` +
      `   source comments today: ${commentCap - commentsLeft()}/${commentCap}`,
  );
} else if (cmd === "set") {
  const [id, status, json] = rest;
  const job = data.jobs.find((j) => j.id === id);
  if (!job) throw new Error(`No job ${id}`);
  job.status = status;
  job.updatedAt = new Date().toISOString();
  if (status !== "failed") delete job.error;
  if (json) Object.assign(job, JSON.parse(json));
  save(data);
  console.log(`${id} -> ${status}`);
} else {
  console.log(
    "Usage: queue.cjs add <url> | playlist <id|url|sync|status|off> | reprocess <all|id...|status> | shorts <all|id...> | list | set <id> <status> [json]",
  );
}

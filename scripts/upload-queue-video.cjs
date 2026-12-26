#!/usr/bin/env node
/**
 * Upload a processed queue video to the Teenage Voice YouTube channel.
 *
 * Thin wrapper around yt/upload-video.cjs (same tokens, receipt and Play Store
 * comment): it builds the metadata file for the job from
 * queue/jobs.json, runs the uploader, then records the YouTube URL back into the job.
 *
 * Usage:
 *   node scripts/upload-queue-video.cjs <id> --channel teenage [--variant main|teenage]
 *        [--privacy public|unlisted|private] [--dry-run] [--no-comment]
 *        [--force] [--replace]
 *
 * --replace allows a second upload for a job that already has a URL (used by
 * the reprocess replacement flow). Unlike --force it still obeys the daily cap.
 *
 * Requires: --confirm is added automatically unless --dry-run.
 *
 * Cadence: 1 upload per channel per calendar day, on alternate days
 * (NAAT_UPLOADS_PER_DAY / NAAT_TEEN_UPLOADS_PER_DAY, NAAT_UPLOAD_ALTERNATE_DAYS=on),
 * tracked separately by channel in queue/uploads.json. When a channel is blocked
 * by cap or alternate-day cadence this script exits 3 (deferral) unless --force /
 * --dry-run. Every real upload is recorded after the receipt.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { ensureThumbnail, ensureTeenThumbnail } = require("./lib/thumbnail.cjs");
const { recordUpload, remainingToday, postingStatus, DAILY_LIMITS } = require("./lib/upload-budget.cjs");
const { buildFullTitle } = require("./lib/title-variants.cjs");
const queueStore = require("./lib/queue-store.cjs");

const ROOT = path.join(__dirname, "..");
const QUEUE_PATH = queueStore.QUEUE_PATH;
const META_DIR = path.join(ROOT, "yt", "queue-uploads");
const UPLOADER = path.join(ROOT, "yt", "upload-video.cjs");
const ENV_PATH = "D:/Projects/naat-collection/.env.naat-collection";
const NAAT_MODULES = "D:/Projects/naat-collection/node_modules";

const CHANNELS = {
  main: {
    prefix: "[No Explanation]",
    intro: "This naat has NO explanation or commentary — pure naat audio only.",
    hashtags: "#naat #islamic #nasheed #noexplanation #owaisrazaqadri",
    tags: ["no explanation", "pure naat", "islamic naat"],
  },
  teenage: {
    prefix: "[Teenage Voice]",
    intro: "Teenage-voice version (+6 semitones) of this naat.",
    hashtags: "#naat #islamic #nasheed #teenagevoice #teenvoice",
    tags: ["teenage voice", "teen voice", "six semitone"],
  },
};

/**
 * Both variants target Teenage Voice but retain separate queue state.
 */
const CHANNEL_STATE = {
  main: {
    urlField: "teenNoExplanationYoutubeUrl",
    idField: "teenNoExplanationYoutubeVideoId",
    channelField: "teenNoExplanationYouTubeChannel",
    atField: "teenNoExplanationUploadedAt",
    receiptField: "teenNoExplanationUploadReceipt",
    thumbField: "thumbPath",
    thumbSetField: "teenNoExplanationThumbnailSet",
    errorField: "teenNoExplanationUploadError",
    rankField: "teenNoExplanationUploadRank",
    metaSuffix: ".no-explanation",
  },
  teenage: {
    urlField: "teenYoutubeUrl",
    idField: "teenYoutubeVideoId",
    channelField: "teenYouTubeChannel",
    atField: "teenUploadedAt",
    receiptField: "teenUploadReceipt",
    thumbField: "teenThumbPath",
    thumbSetField: "teenThumbnailSet",
    errorField: "teenUploadError",
    rankField: "teenYoutubeUploadRank",
    metaSuffix: ".teenage",
  },
};

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const has = (name) => process.argv.includes(name);

const loadQueue = queueStore.load;
const saveQueue = queueStore.save;

/** Read the small subset of .env we need (no dotenv dependency in this process). */
function readEnv(keys) {
  const out = {};
  const text = fs.readFileSync(ENV_PATH, "utf-8");
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || !keys.includes(m[1])) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  for (const k of keys) if (!out[k] && process.env[k]) out[k] = process.env[k];
  return out;
}

function fmtDuration(seconds) {
  const total = Math.round(Number(seconds) || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

function probeDuration(file) {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
    { encoding: "utf-8" },
  ).trim();
  return Number(out) || 0;
}

/** Resolve the cut file for a job, tolerating older jobs without videoOutput. */
function videoPathFor(job, variant = "main") {
  const suffix = variant === "teenage" ? " [teenage voice]" : "";
  const candidates =
    variant === "teenage"
      ? [job.teenVideoOutput, job.title ? path.join(ROOT, "cut", `${job.id} - ${job.title}${suffix}.mp4`) : null]
      : [job.videoOutput, job.title ? path.join(ROOT, "cut", `${job.id} - ${job.title}.mp4`) : null];
  for (const p of candidates.filter(Boolean)) if (fs.existsSync(p)) return p;
  if (variant === "teenage") {
    throw new Error(`No teenage video for ${job.id} — run the teenage step first`);
  }
  if (job.videoOutput) throw new Error(`Cut video is missing: ${job.videoOutput}`);
  throw new Error(`No cut video found for ${job.id} — run the processing step first`);
}

function buildMeta(job, videoPath, variant, privacy, thumbPath) {
  const ch = CHANNELS[variant];
  if (!ch) throw new Error(`Unknown video variant "${variant}"`);
  const env = readEnv(["APP_NAME", "PLAY_STORE_URL"]);
  const track = (job.title || job.id).replace(/\s+/g, " ").trim();
  const duration = probeDuration(videoPath);

  const title = buildFullTitle(variant, ch.prefix, track, job.id);
  const description = [
    ch.intro,
    "",
    `🎵 ${track}`,
    `🎤 ${env.APP_NAME || "Owais Raza Qadri"}`,
    `⏱ ${fmtDuration(duration)}`,
    "",
    `📥 Download the ${env.APP_NAME || "Owais Raza Qadri"} app from Google Play Store:`,
    env.PLAY_STORE_URL || "https://play.google.com/store/apps/details?id=com.owaisrazaqadri",
    "",
    ch.hashtags,
  ].join("\n");

  const tags = ["naat", "islamic", "nasheed", ...ch.tags, track.toLowerCase().slice(0, 80)];

  return {
    videoPath,
    thumbPath: thumbPath || undefined,
    title,
    description,
    tags: [...new Set(tags)],
    categoryId: "22",
    defaultLanguage: "en",
    privacyStatus: privacy,
    selfDeclaredMadeForKids: false,
  };
}

const jobId = process.argv[2];
const CHANNEL_KEY = String(arg("--channel", "main"));
const VARIANT = String(arg("--variant", CHANNEL_KEY === "teenage" ? "teenage" : "main"));
const PRIVACY = String(arg("--privacy", "public"));
const DRY_RUN = has("--dry-run");
const COMMENT = !has("--no-comment");
const FORCE = has("--force");
const REPLACE = has("--replace");

if (!jobId) {
  console.error("Usage: upload-queue-video.cjs <id> [--channel main|teenage] [--privacy ...] [--dry-run] [--no-comment] [--force] [--replace]");
  process.exit(1);
}

const data = loadQueue();
const job = data.jobs.find((j) => j.id === jobId);
if (!job) throw new Error(`No job ${jobId} in queue/jobs.json`);
if (CHANNEL_KEY !== "teenage") {
  throw new Error("Main-channel uploads are disabled. Uploads must target --channel teenage.");
}
const state = CHANNEL_STATE[VARIANT];
if (!state) throw new Error(`Unknown video variant "${VARIANT}" (use main|teenage)`);

const existingUrl = job[state.urlField];
if (existingUrl && !FORCE && !REPLACE) {
  console.log(`${job.id} ${VARIANT} version already uploaded to ${CHANNEL_KEY}: ${existingUrl}`);
  console.log("Use --replace (keeps the daily cap) or --force (ignores it) to upload again.");
  process.exit(0);
}

// Hard daily cap / alternate-day cadence gate per channel. Exit 3 tells the
// pipeline this is a deferral, not a failure, so the job stays queued.
if (!DRY_RUN && !FORCE) {
  const gate = postingStatus(CHANNEL_KEY);
  if (!gate.ok) {
    console.log(`${CHANNEL_KEY} upload deferred (${gate.reason}) — ${job.id} stays queued.`);
    console.log("Use --force to override.");
    process.exit(3);
  }
}

const videoPath = videoPathFor(job, VARIANT);
const thumbPath =
  VARIANT === "teenage"
    ? job.teenThumbPath && fs.existsSync(job.teenThumbPath)
      ? job.teenThumbPath
      : ensureTeenThumbnail(job.id, path.join(ROOT, "download"))
    : job.thumbPath && fs.existsSync(job.thumbPath)
      ? job.thumbPath
      : ensureThumbnail(job.id, path.join(ROOT, "download"));
if (!thumbPath) console.warn(`[${job.id}] no thumbnail available — uploading without one`);
const meta = buildMeta(job, videoPath, VARIANT, PRIVACY, thumbPath);

fs.mkdirSync(META_DIR, { recursive: true });
const metaPath = path.join(META_DIR, `${job.id}${state.metaSuffix}.meta.json`);
const resultPath = metaPath.replace(/\.json$/, "-result.json");
fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
if (fs.existsSync(resultPath)) fs.unlinkSync(resultPath);

console.log(`[${job.id}] uploading ${path.basename(videoPath)}`);
console.log(`  title  : ${meta.title}`);
console.log(`  privacy: ${meta.privacyStatus}`);
console.log(`  thumb  : ${meta.thumbPath || "(none)"}`);
console.log(`  meta   : ${metaPath}`);

const args = [UPLOADER, "--meta", metaPath, "--channel", CHANNEL_KEY];
if (!DRY_RUN) args.push("--confirm");
if (COMMENT && !DRY_RUN) args.push("--comment");

const env = {
  ...process.env,
  NODE_PATH: [process.env.NODE_PATH, NAAT_MODULES].filter(Boolean).join(path.delimiter),
};

try {
  execFileSync(process.execPath, args, { stdio: "inherit", env, cwd: ROOT });
} catch (err) {
  throw new Error(`uploader failed for ${job.id}: ${err.message.split("\n")[0]}`);
}

if (DRY_RUN) {
  console.log(`[${job.id}] dry run — nothing uploaded`);
  process.exit(0);
}

const receipt = JSON.parse(fs.readFileSync(resultPath, "utf-8"));
queueStore.updateJob(job.id, (saved) => {
  Object.assign(saved, {
    [state.urlField]: receipt.url,
    [state.idField]: receipt.videoId,
    [state.channelField]: receipt.channel,
    [state.atField]: receipt.at,
    [state.receiptField]: resultPath,
    [state.thumbField]: thumbPath || undefined,
    [state.thumbSetField]: Boolean(receipt.thumbnail),
    updatedAt: new Date().toISOString(),
  });
  delete saved[state.errorField];
  delete saved[state.rankField];
});
const quota = recordUpload(job.id, CHANNEL_KEY);
console.log(
  `[${job.id}] ${CHANNEL_KEY} uploaded -> ${receipt.url}${receipt.thumbnail ? " (with thumbnail)" : ""}` +
    `  [${quota.count}/${quota.limit} ${CHANNEL_KEY} uploads today]`,
);

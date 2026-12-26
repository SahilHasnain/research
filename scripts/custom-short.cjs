#!/usr/bin/env node
/**
 * Interactive custom Short: pick a channel, pick one of its local full videos,
 * give a time range, and this builds a 9:16 clip and uploads it to that channel.
 *
 * Uses the channel's own video (main cut for main, teenage-voice MP4 for
 * teenage), the same 1080x1920 center crop, a full-video-link comment (no app
 * comment, to save the limited YouTube comment budget) and the same daily
 * Shorts budget as the automatic start/end Shorts.
 *
 * Usage:
 *   node scripts/custom-short.cjs            # interactive, asks before uploading
 *   node scripts/custom-short.cjs --dry-run  # build nothing, upload nothing
 *   node scripts/custom-short.cjs --force    # ignore the daily Shorts cap/gap
 */
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawnSync } = require("child_process");
const { buildClip, probeDuration } = require("./lib/shorts.cjs");
const {
  remainingToday,
  recordUpload,
  postingStatus,
  DAILY_LIMIT,
} = require("./lib/short-budget.cjs");

const ROOT = path.join(__dirname, "..");
const QUEUE_PATH = path.join(ROOT, "queue", "jobs.json");
const META_DIR = path.join(ROOT, "yt", "queue-uploads");
const CUT_DIR = path.join(ROOT, "cut");
const UPLOADER = path.join(ROOT, "yt", "upload-video.cjs");
const ENV_PATH = "D:/Projects/naat-collection/.env.naat-collection";
const NAAT_MODULES = "D:/Projects/naat-collection/node_modules";

const DRY_RUN = process.argv.includes("--dry-run");
const FORCE = process.argv.includes("--force");

const CHANNELS = {
  main: {
    prefix: "[No Explanation]",
    hashtags: "#shorts #naat #noexplanation #owaisrazaqadri",
    videoField: "videoOutput",
    thumbField: "thumbPath",
    urlField: "youtubeUrl",
  },
  teenage: {
    prefix: "[Teenage Voice]",
    hashtags: "#shorts #naat #teenagevoice #owaisrazaqadri",
    videoField: "teenVideoOutput",
    thumbField: "teenThumbPath",
    urlField: "teenYoutubeUrl",
  },
};

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (question) => new Promise((resolve) => rl.question(question, resolve));

function load() {
  return JSON.parse(fs.readFileSync(QUEUE_PATH, "utf-8"));
}
function save(data) {
  fs.writeFileSync(QUEUE_PATH, JSON.stringify(data, null, 2));
}
function stamp(id, entry) {
  const data = load();
  const job = data.jobs.find((j) => j.id === id);
  if (job) {
    job.customShorts = [...(job.customShorts || []), { ...entry, at: new Date().toISOString() }];
    job.updatedAt = new Date().toISOString();
  }
  save(data);
}
function readEnv(keys) {
  const out = {};
  const text = fs.readFileSync(ENV_PATH, "utf-8");
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && keys.includes(m[1])) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}
function truncate(s, n = 72) {
  const text = String(s || "").replace(/\s+/g, " ").trim();
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

/** Accept 5:33, 05:33, 1:05:33, 333 (seconds). */
function parseTime(text) {
  const raw = String(text || "").trim();
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(raw)) return null;
  const parts = raw.split(":").map(Number);
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}
function parseRange(text) {
  const m = String(text || "").trim().match(/^([0-9:]+)\s*[-–—]\s*([0-9:]+)$/);
  if (!m) return null;
  return { start: parseTime(m[1]), end: parseTime(m[2]) };
}
function stampTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
function safeName(seconds) {
  return `${Math.floor(seconds / 60)}m${String(Math.floor(seconds % 60)).padStart(2, "0")}s`;
}
async function choose(list, label, render) {
  for (;;) {
    list.forEach((item, i) => console.log(`  ${i + 1}) ${render(item)}`));
    const answer = (await ask(`Pick ${label} (number, or part of the title; blank to cancel): `)).trim();
    if (!answer) return null;
    const n = Number(answer);
    if (Number.isInteger(n) && n >= 1 && n <= list.length) return list[n - 1];
    const needle = answer.toLowerCase();
    const matches = list.filter((item) => String(item.title || "").toLowerCase().includes(needle));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      console.log(`\n${matches.length} videos match "${answer}" — pick one from the list above.`);
      continue;
    }
    console.log(`Nothing matched "${answer}".`);
  }
}

async function main() {
  const data = load();

  // Channel
  console.log("Channel:");
  console.log("  1) main          [No Explanation]");
  console.log("  2) teenage       [Teenage Voice]");
  const chAnswer = (await ask("Channel (1/2 or name): ")).trim().toLowerCase();
  const channel = ["1", "main"].includes(chAnswer)
    ? "main"
    : ["2", "teenage", "teen"].includes(chAnswer)
      ? "teenage"
      : null;
  if (!channel) throw new Error("Unknown channel");
  const cfg = CHANNELS[channel];

  const available = data.jobs.filter((j) => j[cfg.videoField] && fs.existsSync(j[cfg.videoField]));
  if (!available.length) throw new Error(`No local ${channel} videos available`);

  console.log(`\nVideos on the ${channel} channel:`);
  const job = await choose(available, "a video", (j) => `${j.id}  ${truncate(j.title)}`);
  if (!job) throw new Error("Cancelled");

  const source = job[cfg.videoField];
  const duration = probeDuration(source);
  console.log(`\nSource : ${source}`);
  console.log(`Length : ${stampTime(Math.floor(duration))}`);

  // Time range
  let range = null;
  while (!range) {
    const answer = (await ask("Clip range (e.g. 5:33-6:29): ")).trim();
    range = parseRange(answer);
    if (!range || range.start === null || range.end === null) {
      console.log("Use START-END, e.g. 5:33-6:29 or 333-389.");
      range = null;
      continue;
    }
    const length = range.end - range.start;
    if (range.start < 0 || length < 2 || length > 180) {
      console.log("Clip must be 2-180 seconds and start at 0 or later.");
      range = null;
      continue;
    }
    if (range.end > duration + 0.5) {
      console.log(`Range ends after the video (${stampTime(Math.floor(duration))}).`);
      range = null;
    }
  }

  const label = `${stampTime(range.start)}-${stampTime(range.end)}`;
  const track = String(job.title || job.id).replace(/\s+/g, " ").trim();
  // Sanitize only the file name — the drive-letter colon in CUT_DIR is valid.
  const outputName = `${job.id} - ${track} - custom ${safeName(range.start)}-${safeName(range.end)}.mp4`
    .replace(/[<>:"|?*]/g, "_");
  const output = path.join(CUT_DIR, outputName);
  const title = `${cfg.prefix} ${track} | Short ${label}`.slice(0, 100);
  const env = readEnv(["APP_NAME", "PLAY_STORE_URL"]);
  const fullUrl = job[cfg.urlField];
  const meta = {
    videoPath: output,
    thumbPath: job[cfg.thumbField] && fs.existsSync(job[cfg.thumbField]) ? job[cfg.thumbField] : undefined,
    title,
    description: [
      `Custom ${Math.round(range.end - range.start)}s clip (${label}) from "${track}".`,
      "",
      fullUrl ? `Full naat: ${fullUrl}` : "",
      env.PLAY_STORE_URL ? `App: ${env.PLAY_STORE_URL}` : "",
      "",
      cfg.hashtags,
    ]
      .filter(Boolean)
      .join("\n"),
    // Passed to the uploader so comment #1 can be the full video link.
    fullVideoUrl: fullUrl || "",
    tags: [
      "shorts", "naat", "islamic", "nasheed",
      ...cfg.hashtags.split(/\s+/).slice(1).map((h) => h.replace(/^#/, "")),
    ],
    categoryId: "22",
    defaultLanguage: "en",
    privacyStatus: "public",
    selfDeclaredMadeForKids: false,
  };

  console.log("\n--- Plan ---");
  console.log(`Channel : ${channel}`);
  console.log(`Video   : ${job.id} — ${truncate(job.title, 100)}`);
  console.log(`Range   : ${label} (${Math.round(range.end - range.start)}s)`);
  console.log(`Clip    : ${output}`);
  console.log(`Title   : ${title}`);
  console.log(`Shorts today: ${DAILY_LIMIT - remainingToday(channel)}/${DAILY_LIMIT} used`);

  if (fs.existsSync(output) && !DRY_RUN) {
    console.log("Clip file already exists — it will be reused.");
  }
  const gate = FORCE ? { ok: true } : postingStatus(channel);
  if (!gate.ok && !DRY_RUN) {
    console.log(`\nDEFER — ${channel} ${gate.reason}. Nothing built.`);
    process.exit(2);
  }
  const confirm = DRY_RUN ? "" : (await ask("\nBuild and upload? [y/N]: ")).trim().toLowerCase();
  if (!["y", "yes"].includes(confirm)) {
    console.log("Cancelled — nothing built or uploaded.");
    return;
  }

  if (!fs.existsSync(output)) {
    console.log("\nBuilding clip...");
    buildClip(source, range.start, range.end, output, channel);
    console.log(`Clip ready: ${output}`);
  }

  fs.mkdirSync(META_DIR, { recursive: true });
  const metaPath = path.join(META_DIR, `${job.id}-custom-${safeName(range.start)}-${safeName(range.end)}.meta.json`);
  const resultPath = metaPath.replace(/\.json$/, "-result.json");
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  if (fs.existsSync(resultPath)) fs.unlinkSync(resultPath);

  const childEnv = {
    ...process.env,
    NODE_PATH: [process.env.NODE_PATH, NAAT_MODULES].filter(Boolean).join(path.delimiter),
  };
  console.log("\nUploading...");
  const run = spawnSync(
    process.execPath,
    [UPLOADER, "--meta", metaPath, "--channel", channel, "--confirm", "--comment"],
    { stdio: "inherit", env: childEnv, cwd: ROOT },
  );
  if (run.status !== 0) throw new Error(`upload failed (exit ${run.status})`);

  const receipt = JSON.parse(fs.readFileSync(resultPath, "utf-8"));
  stamp(job.id, {
    channel,
    source: job.id,
    range: label,
    start: range.start,
    end: range.end,
    file: output,
    url: receipt.url,
    videoId: receipt.videoId,
    receipt: resultPath,
  });
  const budget = recordUpload(job.id, `custom-${label}`, channel);
  console.log(`\nUploaded: ${receipt.url} [${budget.count}/${budget.limit} ${channel} Shorts today]`);
}

main()
  .catch((err) => {
    console.error(`\nERROR: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => rl.close());

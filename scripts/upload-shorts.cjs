#!/usr/bin/env node
/**
 * Upload the locally generated 60s vertical Shorts (first/last minute).
 *
 * This is OPT-IN and separate from the normal flow: each upload costs 1600
 * YouTube quota units, so shorts have their own daily budget
 * (queue/short-uploads.json, 1 per channel/day by default, alternate days,
 * 1-hour gap on the same channel). Most-recent Instagram posts go first.
 *
 * Usage:
 *   node scripts/upload-shorts.cjs all                    # preview
 *   node scripts/upload-shorts.cjs all --confirm          # upload
 *   node scripts/upload-shorts.cjs <id> [id...] --confirm
 *   node scripts/upload-shorts.cjs all --confirm --channel teenage
 *   node scripts/upload-shorts.cjs all --confirm --force  # ignore caps/state
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { shortPaths } = require("./lib/shorts.cjs");
const { normalizeShortRank } = require("./lib/short-rank.cjs");
const { recordUpload, postingStatus, DAILY_LIMIT, alternateDaysEnabled } = require("./lib/short-budget.cjs");
const { buildShortTitle } = require("./lib/title-variants.cjs");
const reels = require("./lib/reels.cjs");

const ROOT = path.join(__dirname, "..");
const QUEUE_PATH = path.join(ROOT, "queue", "jobs.json");
const META_DIR = path.join(ROOT, "yt", "queue-uploads");
const UPLOADER = path.join(ROOT, "yt", "upload-video.cjs");
const NAAT_MODULES = "D:/Projects/naat-collection/node_modules";
const ENV_PATH = "D:/Projects/naat-collection/.env.naat-collection";

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const has = (name) => process.argv.includes(name);

const selector = process.argv[2];
if (!selector || selector.startsWith("--")) {
  console.error("Usage: upload-shorts.cjs all|<id> [id...] [--confirm] [--channel main|teenage] [--force]");
  process.exit(1);
}
const CONFIRM = has("--confirm");
const FORCE = has("--force");
const ONLY_CHANNEL = arg("--channel", null);
if (ONLY_CHANNEL && !["main", "teenage"].includes(ONLY_CHANNEL)) {
  throw new Error(`Unknown --channel "${ONLY_CHANNEL}" (use main|teenage)`);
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
  if (job) {
    job.shortUploads = { ...(job.shortUploads || {}), ...extra };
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
function probeDuration(file) {
  return Number(
    require("child_process")
      .execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], {
        encoding: "utf-8",
      })
      .trim(),
  ) || 0;
}

const CHANNELS = {
  main: {
    prefix: "[No Explanation]",
    intro: "60-second clip from our no-explanation naat.",
    hashtags: "#shorts #naat #noexplanation #owaisrazaqadri",
    pathFields: { start: "shortStartPath", end: "shortEndPath" },
    videoField: "videoOutput",
    thumbField: "thumbPath",
    urlField: "youtubeUrl",
  },
  teenage: {
    prefix: "[Teenage Voice]",
    intro: "60-second clip from the teenage-voice version.",
    hashtags: "#shorts #naat #teenagevoice #owaisrazaqadri",
    pathFields: { start: "teenShortStartPath", end: "teenShortEndPath" },
    videoField: "teenVideoOutput",
    thumbField: "teenThumbPath",
    urlField: "teenYoutubeUrl",
  },
};

const data = load();
const jobs =
  selector === "all"
    ? data.jobs.filter((j) => j.videoOutput || j.teenVideoOutput)
    : selector.split(",").map((id) => data.jobs.find((j) => j.id === id)).filter(Boolean);
if (!jobs.length) {
  console.log("No jobs with local videos found.");
  process.exit(0);
}

/** Stamp a custom Short's upload receipt back into queue/jobs.json. */
function stampCustom(id, index, extra) {
  const fresh = load();
  const job = fresh.jobs.find((j) => j.id === id);
  if (job?.customShorts?.[index]) {
    const custom = job.customShorts[index];
    Object.assign(custom, extra, { uploadedAt: new Date().toISOString() });
    delete custom.shortRank;
    delete custom.rankSetAt;
    delete custom.priorityShort;
    delete custom.prioritySetAt;
    job.updatedAt = new Date().toISOString();
    save(fresh);
  }
}

/**
 * Build the candidate list once.
 *
 * Ranking: most-recent Instagram post first, then web rank (1 = highest), then
 * Shorts with a full-video YouTube URL, then customs over autos, then existing
 * job/channel order. A rank is cleared once the Short has been uploaded to
 * YouTube or posted to Instagram.
 */
function candidates() {
  const list = [];
  const igPosted = reels.loadProgress().reels || {};
  for (const job of jobs) {
    const id = job.id;
    const track = String(job.title || id).replace(/\s+/g, " ").trim();

    (job.customShorts || []).forEach((custom, index) => {
      const channel = custom.channel === "teenage" ? "teenage" : "main";
      if (ONLY_CHANNEL && channel !== ONLY_CHANNEL) return;
      const cfg = CHANNELS[channel];
      if (!custom.file || !fs.existsSync(custom.file)) return;
      const key = `${id}:custom-${index + 1}`;
      const igUploadedAt = igPosted[key]?.uploadedAt || null;
      const alreadyPosted = Boolean(igUploadedAt);
      if (alreadyPosted) reels.clearRankForCustomKey(key);
      const alreadyUploaded = Boolean(custom.url && custom.videoId) || Boolean(custom.uploadedAt);
      if (alreadyUploaded && !FORCE) return;
      const shortRank = alreadyPosted
        ? null
        : normalizeShortRank(custom.shortRank, custom.priorityShort);
      const rankActive = shortRank !== null && !alreadyUploaded;
      const range = custom.range || `${custom.start ?? 0}-${custom.end ?? 0}`;
      list.push({
        type: "custom",
        igKey: key,
        igUploadedAt,
        shortRank,
        rankActive,
        priorityShort: Boolean(custom.priorityShort),
        priorityActive: rankActive, // legacy alias
        id,
        job,
        index,
        channel,
        cfg,
        videoPath: custom.file,
        label: `${id} ${channel}/custom ${range}`,
        title: (custom.title || track).slice(0, 100),
        description: [
          `Custom ${Math.round((custom.end || 0) - (custom.start || 0))}s clip (${range}) from "${track}".`,
          "",
          job[cfg.urlField] ? `Full naat: ${job[cfg.urlField]}` : "",
          readEnv(["PLAY_STORE_URL"]).PLAY_STORE_URL
            ? `App: ${readEnv(["PLAY_STORE_URL"]).PLAY_STORE_URL}`
            : "",
          "",
          cfg.hashtags,
        ]
          .filter(Boolean)
          .join("\n"),
        fullVideoUrl: job[cfg.urlField] || "",
        thumbPath:
          job[cfg.thumbField] && fs.existsSync(job[cfg.thumbField])
            ? job[cfg.thumbField]
            : undefined,
        budgetKey: `custom-${range}`,
        metaName: `${id}-custom-${index + 1}.meta.json`,
      });
    });

    for (const channel of ONLY_CHANNEL ? [ONLY_CHANNEL] : ["main", "teenage"]) {
      const cfg = CHANNELS[channel];
      const source = job[cfg.videoField];
      if (!source) continue;
      const paths = shortPaths(source);
      for (const key of ["start", "end"]) {
        const stateKey = `${channel}-${key}`;
        if (job.shortUploads?.[stateKey]?.videoId && !FORCE) continue;
        const videoPath = job[cfg.pathFields[key]] || paths[key];
        if (!fs.existsSync(videoPath)) continue;
        const igKey = `${id}:${channel}-${key}`;
        const igUploadedAt = igPosted[igKey]?.uploadedAt || null;
        list.push({
          type: "auto",
          igKey,
          igUploadedAt,
          id,
          job,
          channel,
          cfg,
          videoPath,
          label: `${id} ${channel}/${key}`,
          title: buildShortTitle(
            channel,
            cfg.prefix,
            track,
            key === "start" ? "1/2" : "2/2",
            `${id}:${channel}:${key}`,
          ),
          description: "",
          fullVideoUrl: job[cfg.urlField] || "",
          thumbPath:
            job[cfg.thumbField] && fs.existsSync(job[cfg.thumbField])
              ? job[cfg.thumbField]
              : undefined,
          stateKey,
          budgetKey: key,
          intro: cfg.intro,
          key,
          metaName: `${id}-short-${channel}-${key}.meta.json`,
        });
      }
    }
  }
  const igTime = (item) => {
    const time = Date.parse(item.igUploadedAt || "");
    return Number.isFinite(time) ? time : 0;
  };
  // Earlier Instagram posts are less urgent; the newest one goes first.
  const rank = (item) => [
    item.igUploadedAt ? 0 : 1,
    item.igUploadedAt ? -igTime(item) : 0,
    item.rankActive ? 0 : 1,
    item.rankActive ? item.shortRank : Number.POSITIVE_INFINITY,
    item.fullVideoUrl ? 0 : 1,
    item.type === "custom" ? 0 : 1,
  ];
  // Equal ranks keep the existing job/channel order (V8 sort is stable).
  return list.sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    for (let i = 0; i < left.length; i += 1) {
      if (left[i] !== right[i]) return left[i] - right[i];
    }
    return 0;
  });
}

console.log(
  `${CONFIRM ? "LIVE" : "DRY RUN"} — ${jobs.length} job(s), ${DAILY_LIMIT} short/channel/day` +
    `${alternateDaysEnabled() ? ", alternate days" : ""}, 1h gap/channel. ` +
    `Order: newest Instagram post > rank 1 > full-video URL > custom > auto.`,
);
if (!CONFIRM) console.log("Add --confirm to actually upload.\n");

const queue = candidates();
let deferred = false;
for (const item of queue) {
  const { id, channel, cfg, label, videoPath } = item;

  if (!CONFIRM) {
    console.log(`  ${label} [${item.type}]: would upload ${path.basename(videoPath)}`);
    continue;
  }
  const gate = FORCE ? { ok: true } : postingStatus(channel);
  if (!gate.ok) {
    console.log(`  ${label} [${item.type}]: DEFER — ${channel} ${gate.reason}`);
    deferred = true;
    continue;
  }

  const current = load().jobs.find((j) => j.id === id) || item.job;
  const env = readEnv(["PLAY_STORE_URL"]);
  const track = String(current.title || id).replace(/\s+/g, " ").trim();
  const fullUrl = item.fullVideoUrl || current[cfg.urlField] || "";
  const length = Math.round(probeDuration(videoPath));
  const description =
    item.type === "custom"
      ? item.description
      : [
          item.intro,
          `${item.key === "start" ? "Opening" : "Final"} ${length}s of "${track}".`,
          "",
          fullUrl ? `Full naat: ${fullUrl}` : "",
          env.PLAY_STORE_URL ? `App: ${env.PLAY_STORE_URL}` : "",
          "",
          cfg.hashtags,
        ]
          .filter(Boolean)
          .join("\n");
  const meta = {
    videoPath,
    thumbPath: item.thumbPath,
    title: item.title,
    description,
    // Upload-time comment flow is controlled by NAAT_UPLOAD_COMMENT_MODE/limit.
    fullVideoUrl: fullUrl,
    tags: [
      "shorts", "naat", "islamic", "nasheed",
      ...cfg.hashtags.split(/\s+/).slice(1).map((h) => h.replace(/^#/, "")),
    ],
    categoryId: "22",
    defaultLanguage: "en",
    privacyStatus: "public",
    selfDeclaredMadeForKids: false,
  };

  fs.mkdirSync(META_DIR, { recursive: true });
  const metaPath = path.join(META_DIR, item.metaName);
  const resultPath = metaPath.replace(/\.json$/, "-result.json");
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  if (fs.existsSync(resultPath)) fs.unlinkSync(resultPath);

  const childEnv = {
    ...process.env,
    NODE_PATH: [process.env.NODE_PATH, NAAT_MODULES].filter(Boolean).join(path.delimiter),
  };
  console.log(`  ${label} [${item.type}]: uploading...`);
  const run = spawnSync(
    process.execPath,
    [UPLOADER, "--meta", metaPath, "--channel", channel, "--confirm", "--comment"],
    { stdio: "inherit", env: childEnv, cwd: ROOT },
  );
  if (run.status !== 0) {
    console.error(`  ${label}: upload failed (exit ${run.status})`);
    continue;
  }
  let receipt;
  try {
    receipt = JSON.parse(fs.readFileSync(resultPath, "utf-8"));
  } catch {
    console.error(`  ${label}: receipt missing — state not updated`);
    continue;
  }
  const stamped = {
    url: receipt.url,
    videoId: receipt.videoId,
    at: receipt.at,
    receipt: resultPath,
  };
  if (item.type === "custom") {
    stampCustom(id, item.index, stamped);
  } else {
    stamp(id, { [item.stateKey]: stamped });
  }
  const budget = recordUpload(id, item.budgetKey, channel);
  console.log(`  ${label}: ${receipt.url} [${budget.count}/${budget.limit} today]`);
}
if (deferred) console.log("\nSome shorts were deferred by the daily cap or 1h gap — re-run later.");
console.log("\nDone.");

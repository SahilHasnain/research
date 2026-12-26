#!/usr/bin/env node
/**
 * Process naat jobs:
 *   1. download MP3 (bestaudio)
 *   2. detect explanation segments via the naat AI service (/detect-segments)
 *   3. cut explanation out of the audio (only if --keep-audio)
 *   4. download the video (<=1080p) and cut the SAME segments out of it — but
 *      if NO explanation segments were detected, skip cutting and use the
 *      original video/audio for every following step
 *   5. delete the MP3s (audio is only needed for detection); keep detection JSON
 *   6. upload no-explanation and teenage variants to the Teenage Voice channel
 *      — skipped when no explanation segments were detected
 *   7. comment on the ORIGINAL naat video linking to our no-explanation cut
 *      — also skipped when there is no main upload to link to
 *   8. teenage-voice version: the video's audio is pitched +6 semitones and
 *      uploaded to the teenage channel as a still-image video (band "TEENAGE
 *      VOICE"). This is the ONLY upload for no-explanation jobs.
 *   9. comment on the teenage upload with a link to the main "[No Explanation]"
 *      video (skipped when no main upload exists).
 *
 * Usage:
 *   node scripts/process-queue.cjs                    # sync playlist + process jobs
 *   node scripts/process-queue.cjs --one              # only one pending job
 *   node scripts/process-queue.cjs --no-playlist-sync # skip the playlist import

 *   node scripts/process-queue.cjs --videos-only      # backfill videos for detected jobs
 *   node scripts/process-queue.cjs --keep-audio       # keep MP3 outputs for debugging
 *   node scripts/process-queue.cjs --keep-video       # keep the downloaded source video
 *   node scripts/process-queue.cjs --no-upload        # cut only, do not upload
 *   node scripts/process-queue.cjs --no-source-comment  # upload only, no source comment
 *   node scripts/process-queue.cjs --no-teen          # skip the teenage channel
 *   node scripts/process-queue.cjs --no-teen-comment  # skip the teen link-back comment
 *   node scripts/process-queue.cjs --reprocess          # re-detect + re-cut locally,
 *                                                      # no uploads/comments (uses
 *                                                      # the ids in queue/reprocess.json)
 *
 * Daily caps (queue/uploads.json): 1 main upload, 1 teenage upload.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync, spawn } = require("child_process");
const { ensureThumbnail } = require("./lib/thumbnail.cjs");
const { recordUpload, remainingToday, postingStatus, DAILY_LIMITS } = require("./lib/upload-budget.cjs");
const { syncPlaylist } = require("./lib/playlist.cjs");
const { buildShorts } = require("./lib/shorts.cjs");
const { loadList: loadReprocessList, markDone: markReprocessDone } = require("./lib/reprocess.cjs");
const { ensureTeenVideo } = require("./lib/teen-local.cjs");

const queueStore = require("./lib/queue-store.cjs");
const youtubeAuto = require("./lib/youtube-auto.cjs");

const ROOT = path.join(__dirname, "..");
const QUEUE_PATH = queueStore.QUEUE_PATH;
const DL_DIR = path.join(ROOT, "download");
const CUT_DIR = path.join(ROOT, "cut");
const AI_URL = process.env.NAAT_AI_URL || "http://localhost:8000/detect-segments";

const LOCK_PATH = path.join(ROOT, "queue", ".processor.lock");

// Local reprocess: rebuild detection + cuts + teen MP4s with the current model.
// Uploads, source comments and teen link-back comments are all disabled.
const REPROCESS = process.argv.includes("--reprocess");
const KEEP_AUDIO = process.argv.includes("--keep-audio");
const KEEP_VIDEO = process.argv.includes("--keep-video");
const VIDEOS_ONLY = process.argv.includes("--videos-only");
const UPLOAD =
  !REPROCESS &&
  !process.argv.includes("--no-upload") &&
  youtubeAuto.autoUploadEnabled();
// Commenting on someone else's video is opt-in: it only runs when explicitly
// enabled, so the scheduled task can never post one before you approve it.
const SOURCE_COMMENT =
  !REPROCESS &&
  !process.argv.includes("--no-source-comment") &&
  process.env.NAAT_SOURCE_COMMENT === "on";
// Teenage-voice versions are part of the normal flow unless disabled.
const TEEN = !process.argv.includes("--no-teen");
// The teenage upload comments on itself with a link to the main version. That
// is our own video (unlike the source comment), so it needs no opt-in env.
const TEEN_COMMENT = !REPROCESS && !process.argv.includes("--no-teen-comment");
const PLAYLIST_SYNC = !REPROCESS && !process.argv.includes("--no-playlist-sync");
const UPLOAD_ATTEMPTS = Number(process.env.NAAT_UPLOAD_ATTEMPTS || 3);
const MAX_AUTO_RETRIES = Number(process.env.NAAT_AUTO_RETRIES || 5);

const load = queueStore.load;
const save = queueStore.save;
const stamp = queueStore.stamp;
function safeName(s) {
  return s.replace(/[\\/:*?"<>|｜]+/g, " ").replace(/\s+/g, " ").trim();
}
function probeJson(file, entries) {
  return JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_entries", entries, "-of", "json", file], {
      encoding: "utf-8",
    }),
  );
}

function downloadAudio(id, audioPath) {
  console.log(`[${id}] downloading MP3...`);
  execFileSync(
    "yt-dlp",
    [
      "--no-playlist", "-f", "bestaudio", "-x", "--audio-format", "mp3",
      "--audio-quality", "0", "--embed-metadata",
      "-o", path.join(DL_DIR, `${id}.%(ext)s`),
      `https://youtu.be/${id}`,
    ],
    { stdio: "inherit" },
  );
  if (!fs.existsSync(audioPath)) throw new Error(`MP3 not produced: ${audioPath}`);
}

function downloadVideo(id) {
  const videoPath = path.join(DL_DIR, `${id}.mp4`);
  if (fs.existsSync(videoPath)) return videoPath;
  console.log(`[${id}] downloading video (max 1080p)...`);
  execFileSync(
    "yt-dlp",
    [
      "--no-playlist",
      "-f", "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
      "--merge-output-format", "mp4",
      "-o", path.join(DL_DIR, `${id}.%(ext)s`),
      `https://youtu.be/${id}`,
    ],
    { stdio: "inherit" },
  );
  if (!fs.existsSync(videoPath)) throw new Error(`Video not produced: ${videoPath}`);
  return videoPath;
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function startTeenBuild(id) {
  const script = path.join(__dirname, "lib", "run-teen-build.cjs");
  const child = spawn(process.execPath, [script, id], {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
    env: process.env,
  });
  let settled = false;
  return {
    child,
    done: new Promise((resolve) => {
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: err.message });
      });
      child.on("exit", (code) => {
        if (settled) return;
        settled = true;
        resolve(code === 0 ? { ok: true } : { ok: false, error: `exit ${code}` });
      });
    }),
  };
}

async function waitTeenBuild(build, id) {
  if (!build) return null;
  const result = await build.done;
  if (!result.ok) console.warn(`[${id}] background teen build failed: ${result.error}`);
  return result;
}

function startDetect(id, audioPath, detPath, duration) {
  const script = path.join(__dirname, "lib", "run-detect.cjs");
  const child = spawn(process.execPath, [script, id, audioPath, detPath, String(duration || 0)], {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
    env: process.env,
  });
  let settled = false;
  return {
    child,
    done: new Promise((resolve) => {
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: err.message });
      });
      child.on("exit", (code) => {
        if (settled) return;
        settled = true;
        resolve(code === 0 ? { ok: true } : { ok: false, error: `exit ${code}` });
      });
    }),
  };
}

async function waitDetect(proc, id, detPath) {
  const result = await proc.done;
  if (!result.ok) throw new Error(`detection failed: ${result.error}`);
  try {
    return JSON.parse(fs.readFileSync(detPath, "utf-8"));
  } catch {
    throw new Error("AI service returned a truncated/invalid JSON body");
  }
}

let activePrefetch = null;

function pickPrefetchCandidate(excludeId) {
  if (!canPrefetchAudio()) return null;
  const data = load();
  const RESUMABLE = new Set(["pending", "detecting", "video-pending"]);
  return data.jobs.find((j) => {
    if (j.id === excludeId) return false;
    if (!RESUMABLE.has(j.status)) return false;
    const audioPath = path.join(DL_DIR, `${j.id}.mp3`);
    return !fs.existsSync(audioPath);
  });
}

function canPrefetchAudio() {
  if (VIDEOS_ONLY || REPROCESS) return false;
  if (activePrefetch) return false;
  const minFreeGb = Number(process.env.NAAT_PREFETCH_MIN_FREE_GB || 5);
  try {
    const { statfsSync } = fs;
    if (typeof statfsSync === "function") {
      const st = statfsSync(DL_DIR);
      const freeGb = (st.bavail * st.bsize) / (1024 ** 3);
      if (freeGb < minFreeGb) return false;
    }
  } catch {}
  return true;
}

function startAudioPrefetch(id) {
  const audioPath = path.join(DL_DIR, `${id}.mp3`);
  if (fs.existsSync(audioPath)) return null;
  console.log(`[${id}] prefetching audio in background...`);
  const child = spawn(
    "yt-dlp",
    [
      "--no-playlist", "-f", "bestaudio", "-x", "--audio-format", "mp3",
      "--audio-quality", "0", "--embed-metadata",
      "-o", path.join(DL_DIR, `${id}.%(ext)s`),
      `https://youtu.be/${id}`,
    ],
    { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"], env: process.env },
  );
  let settled = false;
  const done = new Promise((resolve) => {
    child.on("error", (err) => { if (!settled) { settled = true; resolve({ ok: false, error: err.message }); } });
    child.on("exit", (code) => { if (!settled) { settled = true; resolve(code === 0 ? { ok: true } : { ok: false, error: `exit ${code}` }); } });
  }).then((r) => {
    if (!r.ok) console.warn(`[${id}] audio prefetch failed: ${r.error}`);
    if (activePrefetch?.id === id) activePrefetch = null;
    return r;
  });
  activePrefetch = { id, child, done };
  return activePrefetch;
}

async function processJob(job) {
  const id = job.id;
  fs.mkdirSync(DL_DIR, { recursive: true });
  fs.mkdirSync(CUT_DIR, { recursive: true });

  const audioPath = path.join(DL_DIR, `${id}.mp3`);
  const detPath = path.join(DL_DIR, `${id}.detect.json`);

  let title = job.title;
  let duration = Number(job.duration || 0);

  if (!VIDEOS_ONLY) {
    if (!fs.existsSync(audioPath)) {
      if (activePrefetch?.id === id) {
        console.log(`[${id}] waiting for prefetched audio...`);
        await activePrefetch.done;
      }
    }
    if (!fs.existsSync(audioPath)) downloadAudio(id, audioPath);
    const info = probeJson(audioPath, "format=duration:format_tags=title").format || {};
    title = safeName(info.tags?.title || job.title || id);
    duration = Number(info.duration || 0);
    stamp(id, "detecting", { title, duration });

    if (!fs.existsSync(detPath)) {
      // Item 1: prefetch next job audio while this job detects.
      const next = pickPrefetchCandidate(id);
      if (next) startAudioPrefetch(next.id);
      const detProc = startDetect(id, audioPath, detPath, duration);
      await waitDetect(detProc, id, detPath);
    }
  }

  if (!title || !duration) {
    const det = JSON.parse(fs.readFileSync(detPath, "utf-8"));
    duration = duration || Number(det.duration || 0);
    if (!title) {
      let probed = "";
      if (fs.existsSync(audioPath)) {
        const info = probeJson(audioPath, "format_tags=title").format || {};
        probed = info.tags?.title || "";
      }
      title = safeName(job.title || probed || id);
    }
  }

  // Decide whether there is anything to cut. An empty speechSegments list means
  // the AI service found no explanation: skip cutting entirely and carry the
  // ORIGINAL video/audio through the upload, source-comment and teenage steps.
  const detection = JSON.parse(fs.readFileSync(detPath, "utf-8"));
  const segments = Array.isArray(detection.speechSegments) ? detection.speechSegments : [];
  const hasSegments = segments.length > 0;
  const cutAudioPath = path.join(CUT_DIR, `${id} - ${title}.mp3`);
  const cutVideoPath = path.join(CUT_DIR, `${id} - ${title}.mp4`);

  const videoIn = downloadVideo(id);
  let audioOut = null;
  let videoOut;

  if (!hasSegments) {
    console.log(`[${id}] no explanation segments detected — using the original video (no cut).`);
    videoOut = videoIn;
    if (KEEP_AUDIO && fs.existsSync(audioPath) && !fs.existsSync(cutAudioPath)) {
      fs.copyFileSync(audioPath, cutAudioPath);
    }
    if (KEEP_AUDIO) audioOut = cutAudioPath;
  } else {
    audioOut = KEEP_AUDIO ? cutAudioPath : null;
    if (KEEP_AUDIO && !fs.existsSync(audioOut)) {
      console.log(`[${id}] cutting explanation out of audio...`);
      execFileSync(
        process.execPath,
        [path.join(__dirname, "cut-explanation.cjs"), detPath, audioPath, audioOut],
        { stdio: "inherit" },
      );
    }
    videoOut = cutVideoPath;
    if (!fs.existsSync(videoOut)) {
      console.log(`[${id}] cutting the same segments out of the video...`);
      execFileSync(
        process.execPath,
        [path.join(__dirname, "cut-video.cjs"), detPath, videoIn, videoOut],
        { stdio: "inherit" },
      );
    }
  }

  // Audio is only needed for detection — drop the MP3s once the video is ready.
  // With no explanation segments the original video still has its own audio, so
  // the teenage step (which extracts from videoOutput) is unaffected.
  if (!KEEP_AUDIO) {
    for (const p of [audioPath, job.output, cutAudioPath]) {
      if (p && p.endsWith(".mp3") && fs.existsSync(p)) {
        fs.unlinkSync(p);
        console.log(`[${id}] removed ${path.basename(p)}`);
      }
    }
  }

  // Free the disk: the downloaded source video is no longer needed once cut.
  // With no explanation segments the original IS the deliverable — keep it.
  if (!KEEP_VIDEO && videoIn !== videoOut && fs.existsSync(videoIn)) {
    fs.unlinkSync(videoIn);
    console.log(`[${id}] removed ${path.basename(videoIn)}`);
  }

  // The original YouTube thumbnail (best size available) goes with the upload.
  const thumbPath = ensureThumbnail(id, DL_DIR);
  console.log(
    thumbPath
      ? `[${id}] thumbnail -> ${path.basename(thumbPath)}`
      : `[${id}] no thumbnail available — will upload without one`,
  );

  stamp(id, "done", {
    title,
    duration,
    detPath,
    output: KEEP_AUDIO ? audioOut : undefined,
    videoOutput: videoOut,
    thumbPath: thumbPath || undefined,
    removedSeconds: hasSegments ? Number(detection.totalSpeechDuration || 0).toFixed(1) : "0.0",
    keptSeconds: hasSegments
      ? Number(detection.totalSingingDuration || 0).toFixed(1)
      : Number(duration || detection.duration || 0).toFixed(1),
    segments,
    noExplanationSegments: !hasSegments,
  });
  console.log(`[${id}] done`);
  console.log(`  video -> ${videoOut}`);

  // Two 60s vertical Shorts (first/last minute) are built locally for free.
  // Uploading them is a separate, quota-controlled manual step.
  try {
    const shorts = buildShorts(videoOut, { band: "main" });
    stamp(id, "done", { shortStartPath: shorts.start, shortEndPath: shorts.end });
  } catch (err) {
    console.warn(`[${id}] short generation failed: ${err.message}`);
  }

  // Overlap: build the teenage local deliverable while the main upload runs.
  // Teenage build is CPU/ffmpeg-heavy; running it in a child process lets the
  // blocking main upload proceed in parallel (item 3).
  const teenBuild =
    TEEN && UPLOAD ? startTeenBuild(id) : null;
  if (teenBuild) console.log(`[${id}] teenage build started in background (overlaps upload)...`);

  // Upload last: the video stays on disk either way, so a failed upload can be
  // retried (next queue run picks up done jobs missing either variant URL).
  if (UPLOAD) {
    try {
      const url = uploadJob(id, "main");
      await waitTeenBuild(teenBuild, id);
      if (url) postUploadSteps(id);
    } catch (err) {
      await waitTeenBuild(teenBuild, id);
      console.error(`[${id}] upload failed: ${err.message}`);
      console.error(`[${id}] video kept — will retry on the next queue run`);
      stamp(id, "done", { uploadError: err.message });
    }
  }
}

/** Upload one finished job via the wrapper (metadata, thumbnail, comment, receipt). */
function uploadJob(id, variant = "main") {
  const urlField = variant === "teenage" ? "teenYoutubeUrl" : "teenNoExplanationYoutubeUrl";
  const prefix = variant === "teenage" ? "teen" : "teenNoExplanation";
  // Re-read the queue: a longer-running processor can hold stale job data while
  // another run (or a manual adoption) records the upload in the meantime.
  const already = load().jobs.find((j) => j.id === id)?.[urlField];
  if (already) {
    console.log(`[${id}] already uploaded: ${already}`);
    return already;
  }

  console.log(`[${id}] uploading to YouTube...`);
  const script = path.join(__dirname, "upload-queue-video.cjs");
  const receiptPath = path.join(ROOT, "yt", "queue-uploads", `${id}${variant === "teenage" ? ".teenage" : ".no-explanation"}.meta-result.json`);
  const started = Date.now();

  /** A receipt means the video already exists online — never upload it twice. */
  function adoptReceipt() {
    try {
      if (fs.statSync(receiptPath).mtimeMs < started - 5000) return null;
      const r = JSON.parse(fs.readFileSync(receiptPath, "utf-8"));
      if (!r.url) return null;
      const fresh = load();
      const job = fresh.jobs.find((j) => j.id === id);
      if (job) {
        Object.assign(job, {
          [urlField]: r.url,
          [`${prefix}YoutubeVideoId`]: r.videoId,
          [`${prefix}YouTubeChannel`]: r.channel,
          [`${prefix}UploadedAt`]: r.at,
          [`${prefix}UploadReceipt`]: receiptPath,
          [`${prefix}ThumbnailSet`]: Boolean(r.thumbnail),
          updatedAt: new Date().toISOString(),
        });
        delete job[`${prefix}UploadError`];
        delete job[`${prefix}UploadRank`];
        save(fresh);
      recordUpload(id, "teenage");
      }
      console.warn(`[${id}] upload did complete (${r.url}) — recorded it instead of retrying`);
      return r.url;
    } catch {
      return null;
    }
  }

  let lastErr;
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
    try {
      execFileSync(process.execPath, [script, id, "--channel", "teenage", "--variant", variant], { stdio: "inherit", cwd: ROOT });
      const saved = load().jobs.find((j) => j.id === id);
      if (saved?.[urlField]) {
        console.log(`[${id}] ${variant} version uploaded -> ${saved[urlField]}`);
        return saved[urlField];
      }
      lastErr = new Error("uploader finished without a YouTube URL");
    } catch (err) {
      const adopted = adoptReceipt();
      if (adopted) return adopted;
      if (err.status === 3) {
        // Daily cap — a deferral, not a failure. Leave the job queued for tomorrow.
        console.warn(`[${id}] daily upload limit reached — leaving it for the next day`);
        return null;
      }
      lastErr = new Error(String(err.message).split("\n")[0].trim());
    }
    console.error(`[${id}] upload attempt ${attempt}/${UPLOAD_ATTEMPTS}: ${lastErr.message}`);
    if (attempt < UPLOAD_ATTEMPTS) sleep(30000);
  }
  throw lastErr;
}

/** Comment on the source naat video, linking the upload we just made. */
function commentSourceJob(id) {
  if (!SOURCE_COMMENT) return;
  console.log(`[${id}] commenting on the original video...`);
  try {
    execFileSync(process.execPath, [path.join(__dirname, "comment-source-video.cjs"), id], {
      stdio: "inherit",
      cwd: ROOT,
    });
  } catch (err) {
    // The wrapper records sourceCommentStatus/Error itself; the upload is fine.
    console.error(`[${id}] source comment failed: ${String(err.message).split("\n")[0].trim()}`);
  }
}

/** Comment on our teenage upload, linking back to the main "[No Explanation]" video. */
function commentTeenJob(id) {
  if (!TEEN_COMMENT) return;
  console.log(`[${id}] commenting on the teenage video...`);
  try {
    execFileSync(process.execPath, [path.join(__dirname, "comment-teen-video.cjs"), id], {
      stdio: "inherit",
      cwd: ROOT,
    });
  } catch (err) {
    // The wrapper records teenCommentStatus/Error itself; the upload is fine.
    console.error(`[${id}] teenage comment failed: ${String(err.message).split("\n")[0].trim()}`);
  }
}

/**
 * Build the teenage-voice deliverable: audio is taken from the already-cut
 * video (so the explanation is gone), pitch-shifted +6 semitones, then married
 * to the "TEENAGE VOICE" band artwork as a still-image MP4.
 */
// ensureTeenVideo is provided by ./lib/teen-local.cjs (shared/idempotent).

/** Upload the teenage-voice video to the teenage channel (no source comment). */
function teenUploadJob(id) {
  if (!UPLOAD || !TEEN) return null;
  const teenGate = postingStatus("teenage");
  if (!teenGate.ok) return null;

  ensureTeenVideo(id);
  console.log(`[${id}] uploading the teenage-voice version...`);
  const script = path.join(__dirname, "upload-queue-video.cjs");

  let lastErr;
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
    try {
      execFileSync(process.execPath, [script, id, "--channel", "teenage"], {
        stdio: "inherit",
        cwd: ROOT,
      });
      const saved = load().jobs.find((j) => j.id === id);
      if (saved?.teenYoutubeUrl) {
        console.log(`[${id}] teenage uploaded -> ${saved.teenYoutubeUrl}`);
        return saved.teenYoutubeUrl;
      }
      lastErr = new Error("teenage uploader finished without a YouTube URL");
    } catch (err) {
      if (err.status === 3) {
        console.warn(`[${id}] daily teenage upload limit reached — deferred`);
        return null;
      }
      lastErr = new Error(String(err.message).split("\n")[0].trim());
    }
    console.error(`[${id}] teenage upload attempt ${attempt}/${UPLOAD_ATTEMPTS}: ${lastErr.message}`);
    if (attempt < UPLOAD_ATTEMPTS) sleep(30000);
  }
  throw lastErr;
}

/**
 * Everything that happens after a main-channel upload: the source comment, the
 * teenage-voice upload, and a comment on that teenage upload linking back to
 * the main version. The teenage upload deliberately never comments on the
 * source video. For no-explanation jobs the main upload is skipped, so only the
 * teenage-voice upload runs (and its link-back comment is skipped too).
 */
function postUploadSteps(id) {
  const job = load().jobs.find((j) => j.id === id);
  if (!job) return;

  // Both video variants are published on Teenage Voice; the no-explanation
  // URL is kept separately from the historical main-channel URL.
  const noExplanation = !!job.noExplanationSegments;
  if (!job.teenNoExplanationYoutubeUrl) return;

  // Any earlier network/upload failure is history now — the video is online.
  if (job.pipelineError || job.uploadError) {
    queueStore.updateJob(id, (saved) => {
      delete saved.pipelineError;
      delete saved.uploadError;
      saved.updatedAt = new Date().toISOString();
    });
  }

  const commentDone =
    job.sourceCommentStatus === "commented" || job.sourceCommentStatus === "skipped";
  if (SOURCE_COMMENT && !noExplanation && !commentDone) commentSourceJob(id);

  if (TEEN && UPLOAD && !job.teenYoutubeUrl) {
    const teenGate = postingStatus("teenage");
    if (!teenGate.ok) {
      console.log(`[${id}] teenage upload deferred — ${teenGate.reason}`);
      return;
    }
    const rankOf = (candidate) => {
      const rank = Number(candidate.teenYoutubeUploadRank);
      return Number.isInteger(rank) && rank > 0 ? rank : Number.POSITIVE_INFINITY;
    };
    const higherRankedTeen = load().jobs.some(
      (candidate) =>
        candidate.id !== id &&
        candidate.status === "done" &&
        !candidate.teenYoutubeUrl &&
        candidate.teenNoExplanationYoutubeUrl &&
        rankOf(candidate) < rankOf(job),
    );
    if (higherRankedTeen) {
      console.log(`[${id}] teenage upload deferred — a higher-ranked teenage upload is waiting`);
      return;
    }
    try {
      teenUploadJob(id);
    } catch (err) {
      console.error(`[${id}] teenage upload failed: ${err.message}`);
      console.error(`[${id}] teenage video kept — will retry on the next queue run`);
      stamp(id, "done", { teenUploadError: err.message });
      return;
    }
  }

  // After the teenage upload, leave a comment on it pointing at the main
  // "[No Explanation]" version. Jobs without a main upload are skipped by the
  // wrapper (there would be nothing to link to).
  if (TEEN && UPLOAD && load().jobs.find((j) => j.id === id)?.teenYoutubeUrl) commentTeenJob(id);
}

/** No-explanation variants also go to the shared Teenage Voice destination. */
function uploadPending(data, skip) {
  if (!UPLOAD || !postingStatus("teenage").ok) return undefined;
  return data.jobs
    .filter(
      (job) =>
        job.status === "done" &&
        !job.teenNoExplanationYoutubeUrl &&
        !skip.has(job.id) &&
        job.videoOutput &&
        fs.existsSync(job.videoOutput),
    )
    .sort((a, b) => {
      const rankA = Number.isInteger(Number(a.teenNoExplanationUploadRank)) && Number(a.teenNoExplanationUploadRank) > 0
        ? Number(a.teenNoExplanationUploadRank) : Number.POSITIVE_INFINITY;
      const rankB = Number.isInteger(Number(b.teenNoExplanationUploadRank)) && Number(b.teenNoExplanationUploadRank) > 0
        ? Number(b.teenNoExplanationUploadRank) : Number.POSITIVE_INFINITY;
      return rankA - rankB;
    })[0];
}

/** Uploaded jobs whose source comment is still owed (failed, deferred or crashed). */
function sourceCommentPending(data, skip) {
  if (!SOURCE_COMMENT) return undefined;
  const DONE = new Set(["commented", "skipped"]);
  return data.jobs.find(
    (job) =>
      job.status === "done" &&
      job.teenNoExplanationYoutubeUrl &&
      !job.noExplanationSegments &&
      !DONE.has(job.sourceCommentStatus) &&
      !skip.has(job.id),
  );
}

/** Uploaded jobs whose teenage-voice version is still owed. */
function teenUploadPending(data, skip) {
  if (!UPLOAD || !TEEN || !postingStatus("teenage").ok) return undefined;
  return data.jobs
    .filter(
      (job) =>
        job.status === "done" &&
        !job.teenYoutubeUrl &&
        // A no-explanation job has no main URL, but still owes its teenage upload.
        job.teenNoExplanationYoutubeUrl &&
        !skip.has(job.id),
    )
    .sort((a, b) => {
      const rankA = Number.isInteger(Number(a.teenYoutubeUploadRank)) && Number(a.teenYoutubeUploadRank) > 0
        ? Number(a.teenYoutubeUploadRank) : Number.POSITIVE_INFINITY;
      const rankB = Number.isInteger(Number(b.teenYoutubeUploadRank)) && Number(b.teenYoutubeUploadRank) > 0
        ? Number(b.teenYoutubeUploadRank) : Number.POSITIVE_INFINITY;
      return rankA - rankB;
    })[0];
}

/** Teenage uploads whose link-back comment to the main version is still owed. */
function teenCommentPending(data, skip) {
  if (!TEEN_COMMENT || !UPLOAD) return undefined;
  const DONE = new Set(["commented", "skipped"]);
  return data.jobs.find(
    (job) =>
      job.status === "done" &&
      job.teenYoutubeUrl &&
      !DONE.has(job.teenCommentStatus) &&
      !skip.has(job.id),
  );
}

function nextJob(data, skip = new Set()) {
  // Reprocess mode is driven strictly by queue/reprocess.json — no uploads,
  // comments or playlist work sneak in.
  if (REPROCESS) {
    const ids = new Set(loadReprocessList().ids);
    const RESUMABLE = new Set(["pending", "detecting", "video-pending"]);
    return data.jobs.find((j) => ids.has(j.id) && RESUMABLE.has(j.status) && !skip.has(j.id));
  }

  // Finished-but-not-uploaded jobs go first: they are quick and the file is done.
  const pendingUpload = uploadPending(data, skip);
  if (pendingUpload) return pendingUpload;

  const pendingComment = sourceCommentPending(data, skip);
  if (pendingComment) return pendingComment;

  const pendingTeen = teenUploadPending(data, skip);
  if (pendingTeen) return pendingTeen;

  const pendingTeenComment = teenCommentPending(data, skip);
  if (pendingTeenComment) return pendingTeenComment;

  if (VIDEOS_ONLY) {
    const j = data.jobs.find((job) => {
      if (skip.has(job.id)) return false;
      const det = path.join(DL_DIR, `${job.id}.detect.json`);
      if (!fs.existsSync(det)) return false;
      // A no-explanation job's deliverable is the original video in DL_DIR, not
      // a cut file in CUT_DIR — don't reprocess it just because no cut exists.
      if (job.noExplanationSegments && job.videoOutput && fs.existsSync(job.videoOutput)) {
        return false;
      }
      const out = job.title ? path.join(CUT_DIR, `${job.id} - ${job.title}.mp4`) : null;
      return !out || !fs.existsSync(out);
    });
    if (j) j.status = "video-pending";
    return j;
  }
  // "detecting" / "video-pending" are resumable: the previous run was killed or
  // the AI service restarted, so the job never reached "done". "failed" jobs are
  // auto-retried a limited number of times so transient download/network issues
  // self-heal without manual queue edits.
  const RESUMABLE = new Set(["pending", "detecting", "video-pending"]);
  return data.jobs.find(
    (j) =>
      !skip.has(j.id) &&
      (RESUMABLE.has(j.status) ||
        (j.status === "failed" && Number(j.autoRetries || 0) < MAX_AUTO_RETRIES)),
  );
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/** Returns false when another processor (e.g. the logon task) already holds the lock. */
function acquireLock() {
  fs.mkdirSync(path.dirname(LOCK_PATH), { recursive: true });
  if (fs.existsSync(LOCK_PATH)) {
    const pid = Number(fs.readFileSync(LOCK_PATH, "utf-8").trim());
    if (pid && pid !== process.pid && pidAlive(pid)) return false;
  }
  fs.writeFileSync(LOCK_PATH, String(process.pid));
  return true;
}

function releaseLock() {
  try {
    if (fs.existsSync(LOCK_PATH) && fs.readFileSync(LOCK_PATH, "utf-8").trim() === String(process.pid)) {
      fs.unlinkSync(LOCK_PATH);
    }
  } catch {}
}

(async () => {
  const one = process.argv.includes("--one");
  const attempted = new Set();

  if (!acquireLock()) {
    console.log("Queue processor already running — nothing to do.");
    return;
  }
  const cleanup = () => releaseLock();
  process.on("exit", cleanup);
  for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) {
    process.on(sig, () => {
      releaseLock();
      process.exit(1);
    });
  }

  // Pull new videos from the configured playlist before choosing a job. A
  // failure here (e.g. temporary network problem) must not block the queue.
  if (PLAYLIST_SYNC) {
    try {
      const sync = syncPlaylist();
      if (sync.enabled && sync.added.length) {
        console.log(`Playlist ${sync.playlistId}: queued ${sync.added.length} new video(s): ${sync.added.join(", ")}`);
      }
    } catch (err) {
      console.warn(`Playlist sync failed: ${err.message.split("\n")[0].trim()} — continuing with the existing queue`);
    }
  }

  let data = load();
  let uploadDeferredLogged = false;
  try {
    for (;;) {
      const job = nextJob(data, attempted);
      if (!job) break;

      // When the daily main upload cap is used, keep processing locally
      // (detect/cut/shorts/teenage build). Upload is deferred and can be run
      // later by the queue/uploader; we must not hard-lock processing.
      const needsMainUpload = job.status !== "done" || !job.teenNoExplanationYoutubeUrl;
      if (UPLOAD && needsMainUpload && !postingStatus("teenage").ok && !uploadDeferredLogged) {
        const gate = postingStatus("teenage");
        console.log(
          `Main upload deferred (${gate.reason}) — processing continues, uploads will be deferred.`,
        );
        uploadDeferredLogged = true;
      }

      attempted.add(job.id);
      try {
        if (job.status === "done") {
          // Cut already exists — the main upload, source comment or teenage
          // version is still missing.
          if (!job.teenNoExplanationYoutubeUrl) {
            const url = uploadJob(job.id, "main");
            if (url) postUploadSteps(job.id);
          } else {
            postUploadSteps(job.id);
          }
        } else {
          await processJob(job);
        }

        if (REPROCESS) {
          // Rebuild the teenage MP4 locally from the freshly cut video, then
          // take this job off the reprocess list. Nothing is uploaded/commented.
          if (TEEN) {
            try {
              ensureTeenVideo(job.id);
            } catch (err) {
              console.error(`[${job.id}] teenage rebuild failed: ${err.message}`);
              stamp(job.id, "done", { teenUploadError: err.message });
            }
          }
          // Marker for the optional replacement phase: upload these rebuilt
          // files and retire the old YouTube versions (separate manual step).
          stamp(job.id, "done", {
            reprocessedAt: new Date().toISOString(),
            replacementDoneAt: undefined,
            replacementMainUrl: undefined,
            replacementTeenUrl: undefined,
            replacementError: undefined,
            replacedMainVideoId: undefined,
            replacedTeenVideoId: undefined,
          });
          markReprocessDone(job.id);
          console.log(`[${job.id}] reprocess complete — ${loadReprocessList().ids.length} left`);
        }
      } catch (err) {
        console.error(`[${job.id}] FAILED: ${err.message}`);
        if (REPROCESS) {
          // Keep it on the reprocess list and make it retryable (network hiccups
          // are common here). The list stays authoritative for this mode.
          stamp(job.id, "pending", { error: err.message });
        } else if (job.status === "done") {
          // State-based retries (missing upload/comment/teen) drive the next run.
          stamp(job.id, "done", { pipelineError: err.message });
        } else {
          const autoRetries =
            Number(job.autoRetries || 0) + (job.status === "failed" ? 1 : 0);
          stamp(job.id, "failed", { error: err.message, autoRetries });
        }
      }
      if (one) break;
      data = load();
    }
  } finally {
    releaseLock();
  }
  console.log("Queue drained.");
})().catch((e) => {
  console.error("Queue processor error:", e);
  releaseLock();
  process.exit(1);
});

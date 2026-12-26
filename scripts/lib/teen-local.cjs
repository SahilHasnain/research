const fs = require("fs");
const path = require("path");
const queueStore = require("./queue-store.cjs");
const { ensureTeenThumbnail } = require("./thumbnail.cjs");
const { extractAudio, pitchShift, buildStillVideo, SEMITONES } = require("./teen-voice.cjs");
const { buildShorts } = require("./shorts.cjs");

const ROOT = path.join(__dirname, "..", "..");
const DL_DIR = path.join(ROOT, "download");
const CUT_DIR = path.join(ROOT, "cut");

/**
 * Build the teenage-voice deliverable locally (no upload).
 * Idempotent: skips existing files, but refreshes job metadata.
 */
function ensureTeenVideo(id, { quiet = false } = {}) {
  const log = quiet ? () => {} : console.log;
  const warn = quiet ? () => {} : console.warn;
  const job = queueStore.load().jobs.find((j) => j.id === id);
  if (!job?.videoOutput || !fs.existsSync(job.videoOutput)) {
    throw new Error("cut video is missing — cannot build the teenage version");
  }

  const teenVideo = path.join(CUT_DIR, `${job.id} - ${job.title} [teenage voice].mp4`);
  let teenThumb =
    job.teenThumbPath && fs.existsSync(job.teenThumbPath) ? job.teenThumbPath : null;
  if (!teenThumb) teenThumb = ensureTeenThumbnail(id, DL_DIR);
  if (!teenThumb) throw new Error("no artwork available for the teenage video");

  if (!fs.existsSync(teenVideo)) {
    const extracted = path.join(DL_DIR, `${id}.m4a`);
    const shifted = path.join(DL_DIR, `${id}-teen.m4a`);
    try {
      log(`[${id}] extracting the cut audio...`);
      extractAudio(job.videoOutput, extracted);
      log(`[${id}] teenage voice (+${SEMITONES} semitones)...`);
      pitchShift(extracted, shifted, SEMITONES);
      log(`[${id}] building the still-image video...`);
      buildStillVideo(shifted, teenThumb, teenVideo);
    } finally {
      for (const p of [extracted, shifted]) {
        try { fs.unlinkSync(p); } catch {}
      }
    }
  }

  queueStore.stamp(id, "done", {
    teenVideoOutput: teenVideo,
    teenThumbPath: teenThumb,
    teenSemitones: SEMITONES,
  });
  log(`[${id}] teenage video -> ${teenVideo}`);

  try {
    const shorts = buildShorts(teenVideo, { band: "teenage" });
    queueStore.stamp(id, "done", { teenShortStartPath: shorts.start, teenShortEndPath: shorts.end });
  } catch (err) {
    warn(`[${id}] teenage short generation failed: ${err.message}`);
  }
  return teenVideo;
}

module.exports = { ensureTeenVideo, SEMITONES };

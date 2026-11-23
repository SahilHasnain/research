/**
 * Build the two 60-second vertical Shorts (first/last minute) for a video.
 *
 * Shorts are a LOCAL artifact: generating them costs nothing and happens as
 * part of normal processing. Uploading them is a separate opt-in step with its
 * own daily budget (scripts/upload-shorts.cjs), because each upload costs 1600
 * YouTube quota units.
 *
 * Framing: center crop to 9:16 (no blurred background), scaled to 1080x1920,
 * with the channel's branded strip (NO EXPLANATION / TEENAGE VOICE) overlaid at
 * the top. The strip assets live in scripts/assets and are rendered by
 * scripts/lib/render-short-bands.ps1.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const SHORT_SECONDS = 60;
const WIDTH = 1080;
const HEIGHT = 1920;

const BAND_ASSETS = {
  main: path.join(__dirname, "..", "assets", "short-band-main.png"),
  teenage: path.join(__dirname, "..", "assets", "short-band-teenage.png"),
};

function probeDuration(file) {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
    { encoding: "utf-8" },
  ).trim();
  return Number(out) || 0;
}

/** Derive the two output paths from any source mp4. */
function shortPaths(videoPath) {
  const dir = path.dirname(videoPath);
  const base = path.basename(videoPath).replace(/\.[^.]+$/, "");
  return {
    start: path.join(dir, `${base} - short start.mp4`),
    end: path.join(dir, `${base} - short end.mp4`),
  };
}

/** min() handles both landscape (crop sides) and portrait (crop top/bottom). */
const CROP = `crop=w='min(iw,ih*9/16)':h='min(ih,iw*16/9)':x='(iw-ow)/2':y='(ih-oh)/2',scale=${WIDTH}:${HEIGHT}`;

function bandAsset(band) {
  if (!band) return null;
  const known = Boolean(BAND_ASSETS[band]);
  const asset = BAND_ASSETS[band] || band; // channel name or explicit image path
  if (fs.existsSync(asset)) return asset;
  if (known) {
    // Self-heal if the tiny PNG assets were not checked out with the repo.
    const renderer = path.join(__dirname, "render-short-bands.ps1");
    console.log("  short band: generating assets...");
    spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", renderer], {
      stdio: "ignore",
    });
    if (fs.existsSync(asset)) return asset;
  }
  throw new Error(`Short band asset not found: ${asset}`);
}

/**
 * Shared ffmpeg command builder. `accurateSeek` puts -ss after -i (frame
 * accurate, used by custom clips); otherwise -ss precedes -i (fast, used for
 * the fixed first/last minute Shorts).
 */
function encodeShort({ videoPath, start, length, output, band, accurateSeek }) {
  const asset = bandAsset(band);
  const args = ["-hide_banner", "-loglevel", "error"];
  if (asset) args.push("-loop", "1", "-i", asset);
  if (!accurateSeek) args.push("-ss", String(start));
  args.push("-i", videoPath);
  if (accurateSeek) args.push("-ss", String(start));
  args.push("-t", String(length));

  if (asset) {
    args.push(
      "-filter_complex",
      `[0:v]scale=${WIDTH}:-2[band];[1:v]${CROP}[base];[base][band]overlay=0:0[v]`,
      "-map", "[v]",
      "-map", "1:a?",
    );
  } else {
    args.push("-vf", CROP);
  }

  args.push(
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart",
    "-y", output,
  );

  execFileSync("ffmpeg", args, { stdio: "inherit" });
  if (!fs.existsSync(output)) throw new Error(`Short not produced: ${output}`);
  return output;
}

/**
 * Generate first/last 60s clips. Existing files are left alone unless `force`
 * is set. Returns { start, end } paths.
 *
 * @param {string} videoPath
 * @param {{band?: 'main'|'teenage'|string, force?: boolean}} [options]
 */
function buildShorts(videoPath, options = {}) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error(`Cannot build shorts — video not found: ${videoPath}`);
  }
  // Validate the band asset once before spending time encoding.
  bandAsset(options.band);

  const paths = shortPaths(videoPath);
  const duration = probeDuration(videoPath);
  const length = Math.min(SHORT_SECONDS, duration || SHORT_SECONDS);
  const starts = { start: 0, end: Math.max(0, duration - length) };

  for (const key of ["start", "end"]) {
    const target = paths[key];
    if (fs.existsSync(target) && !options.force) continue;
    console.log(`  short ${key}: ${Math.round(starts[key])}s -> ${Math.round(length)}s${options.band ? ` [band: ${options.band}]` : ""}`);
    encodeShort({
      videoPath,
      start: starts[key],
      length,
      output: target,
      band: options.band,
      accurateSeek: false,
    });
  }
  return paths;
}

/**
 * Cut an arbitrary [start, end] range from a local video into a vertical Short.
 * Uses -ss after -i so the user-supplied endpoints are frame-accurate.
 *
 * @param {string} videoPath
 * @param {number} startSeconds
 * @param {number} endSeconds
 * @param {string} outputPath
 * @param {'main'|'teenage'|string} [band]
 */
function buildClip(videoPath, startSeconds, endSeconds, outputPath, band) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error(`Cannot build clip — video not found: ${videoPath}`);
  }
  bandAsset(band);
  const duration = probeDuration(videoPath);
  if (!(startSeconds >= 0) || !(endSeconds > startSeconds)) {
    throw new Error(`Invalid range: ${startSeconds} -> ${endSeconds}`);
  }
  if (endSeconds > duration + 0.5) {
    throw new Error(`Range ends at ${endSeconds}s but the video is only ${Math.round(duration)}s long`);
  }
  const length = Math.min(endSeconds, duration) - startSeconds;
  if (length < 2 || length > 180) throw new Error(`Clip must be 2-180s (got ${Math.round(length)}s)`);

  encodeShort({ videoPath, start: startSeconds, length, output: outputPath, band, accurateSeek: true });
  return outputPath;
}

module.exports = { buildShorts, buildClip, shortPaths, probeDuration, SHORT_SECONDS };

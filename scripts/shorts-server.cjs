#!/usr/bin/env node
/**
 * Local-only Shorts player server.
 *
 *   node scripts/shorts-server.cjs          # http://127.0.0.1:8787
 *   PORT=9000 node scripts/shorts-server.cjs
 *
 * Serves the built React app from web/dist, a JSON list of local Shorts from
 * queue/jobs.json, and the MP4 files themselves with HTTP Range support so the
 * browser can seek. Binds to localhost only — nothing is exposed to the LAN.
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { execFileSync, execFile, spawn } = require("child_process");
const { prepareCustomShort, stampCustomShort, stampTime } = require("./lib/custom-short-local.cjs");
const { updateJob, update: updateQueue } = require("./lib/queue-store.cjs");
const { normalizeShortRank } = require("./lib/short-rank.cjs");
const youtubeAuto = require("./lib/youtube-auto.cjs");
const reels = require("./lib/reels.cjs");

const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, "web", "dist");
const JOBS_FILE = path.join(ROOT, "queue", "jobs.json");
const THUMBS_DIR = path.join(ROOT, "queue", "thumbs");
const PORT = Number(process.env.PORT || 8787);
const HOST = "127.0.0.1";
const WORKER = path.join(__dirname, "lib", "custom-short-worker.cjs");
const INSTAGRAM_BOT = path.join(__dirname, "instagram-reel-bot.cjs");
const UPLOAD_QUEUE_VIDEO = path.join(__dirname, "upload-queue-video.cjs");
const FORCE_UPLOAD_BOTH = path.join(__dirname, "force-upload-both.cjs");
const INSTAGRAM_MODULES = "D:/Projects/naat-collection/node_modules";
const MAX_ACTIVE_BUILDS = 2;

// In-memory build queue. Jobs are accepted instantly and encoded in workers.
const clipJobs = [];
let activeBuilds = 0;

// Explicit, web-triggered Instagram uploads. Only one browser session at a time.
const instagramForceJobs = new Map();
const youtubeForceJobs = new Map();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
};

function loadJobs() {
  try {
    return JSON.parse(fs.readFileSync(JOBS_FILE, "utf-8")).jobs || [];
  } catch (err) {
    console.error(`Cannot read ${JOBS_FILE}: ${err.message}`);
    return [];
  }
}

/** Parse a stable custom Short key: <jobId>:custom-<1-based index>. */
function parseCustomKey(value) {
  const match = /^(.+):custom-(\d+)$/.exec(String(value || ""));
  if (!match) return null;
  const index = Number(match[2]) - 1;
  if (!Number.isInteger(index) || index < 0) return null;
  return { jobId: match[1], index };
}

/** Blank/0/reset clears the rank; otherwise 1..9999, with 1 = highest. */
function parseShortRank(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim().toLowerCase();
  if (!text || ["0", "reset", "clear", "none", "null"].includes(text)) return null;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1 || value > 9999) {
    throw new Error("Rank must be a whole number from 1 to 9999, or blank to reset");
  }
  return value;
}

function instagramPosted() {
  try {
    return reels.loadProgress().reels || {};
  } catch {
    return {};
  }
}

/** True when a custom Short is uploaded/posted and no longer rank-editable. */
function customShortDone(custom, key, posted) {
  return Boolean(custom?.url || custom?.uploadedAt || posted?.[key]?.uploadedAt);
}

/** Clear saved ranks for custom Shorts already uploaded/posted anywhere. */
function clearCompletedRanks() {
  const posted = instagramPosted();
  try {
    return updateQueue((data) => {
      let cleared = 0;
      for (const job of data.jobs || []) {
        (job.customShorts || []).forEach((custom, index) => {
          const key = `${job.id}:custom-${index + 1}`;
          const done = Boolean(custom.url || custom.uploadedAt || posted[key]?.uploadedAt);
          if (
            done &&
            (custom.shortRank != null ||
              custom.rankSetAt ||
              custom.priorityShort ||
              custom.prioritySetAt)
          ) {
            delete custom.shortRank;
            delete custom.rankSetAt;
            delete custom.priorityShort;
            delete custom.prioritySetAt;
            cleared += 1;
          }
        });
      }
      return cleared;
    });
  } catch (err) {
    console.error(`Cannot clear completed ranks: ${err.message}`);
    return 0;
  }
}

function listShorts() {
  const items = [];
  for (const job of loadJobs()) {
    const common = {
      jobId: job.id,
      title: job.title || job.id,
      jobStatus: job.status || null,
      reprocessedAt: job.reprocessedAt || null,
    };

    const add = (key, filePath, channel, label) => {
      if (!filePath || !fs.existsSync(filePath)) return;
      const stat = fs.statSync(filePath);
      const relative = path.relative(ROOT, filePath).replace(/\\/g, "/");
      const receipt = job.shortUploads?.[`${channel}-${key}`];
      items.push({
        id: `${job.id}:${channel}-${key}`,
        ...common,
        key,
        channel,
        label,
        file: relative,
        url: `/media/${relative.split("/").map(encodeURIComponent).join("/")}`,
        bytes: stat.size,
        modified: stat.mtime.toISOString(),
        uploaded: Boolean(receipt?.url),
        youtubeUrl: receipt?.url || null,
      });
    };

    add("start", job.shortStartPath, "main", "First minute");
    add("end", job.shortEndPath, "main", "Last minute");
    add("start", job.teenShortStartPath, "teenage", "First minute");
    add("end", job.teenShortEndPath, "teenage", "Last minute");

    (job.customShorts || []).forEach((custom, i) => {
      if (!custom.file) return;
      const channel = custom.channel === "teenage" ? "teenage" : "main";
      const label = custom.range ? `Custom ${custom.range}` : "Custom clip";
      const key = `custom-${i + 1}`;
      if (!fs.existsSync(custom.file)) return;
      const stat = fs.statSync(custom.file);
      const relative = path.relative(ROOT, custom.file).replace(/\\/g, "/");
      items.push({
        id: `${job.id}:${key}`,
        ...common,
        key,
        channel,
        label,
        file: relative,
        url: `/media/${relative.split("/").map(encodeURIComponent).join("/")}`,
        bytes: stat.size,
        modified: stat.mtime.toISOString(),
        uploaded: Boolean(custom.url),
        youtubeUrl: custom.url || null,
        instagramTitle: custom.instagramTitle || "",
        shortRank: normalizeShortRank(custom.shortRank, custom.priorityShort),
        priorityShort: Boolean(custom.priorityShort),
        fullVideoUrl: (channel === "teenage" ? job.teenYoutubeUrl : job.teenNoExplanationYoutubeUrl) || null,
      });
    });
  }
  return items.sort((a, b) => b.modified.localeCompare(a.modified));
}

/** Audio tracks from the full MP4s used for uploads (main cut + teenage voice). */
function listAudioTracks() {
  const items = [];
  for (const job of loadJobs()) {
    for (const [channel, file, youtubeUrl] of [
      ["main", job.videoOutput, job.teenNoExplanationYoutubeUrl],
      ["teenage", job.teenVideoOutput, job.teenYoutubeUrl],
    ]) {
      if (!file || !fs.existsSync(file)) continue;
      const stat = fs.statSync(file);
      const relative = path.relative(ROOT, file).replace(/\\/g, "/");
      items.push({
        id: `${job.id}:video-${channel}`,
        jobId: job.id,
        title: job.title || job.id,
        channel,
        key: "video",
        label: channel === "main" ? "Full naat" : "Full teenage voice",
        file: relative,
        url: `/media/${relative.split("/").map(encodeURIComponent).join("/")}`,
        thumb: `/api/thumb/${thumbName({ id: `${job.id}:video-${channel}` })}.jpg`,
        bytes: stat.size,
        modified: stat.mtime.toISOString(),
        uploaded: Boolean(youtubeUrl),
        youtubeUrl: youtubeUrl || null,
        uploadRank: channel === "main" ? Number(job.teenNoExplanationUploadRank) || null : Number(job.teenYoutubeUploadRank) || null,
      });
    }
  }
  return items.sort((a, b) => b.modified.localeCompare(a.modified));
}

function thumbName(item) {
  return String(item.id).replace(/[^A-Za-z0-9_-]/g, "_");
}

function thumbFile(name) {
  return path.join(THUMBS_DIR, `${name}.jpg`);
}

/** Generate a small thumbnail from the first seconds of a local MP4, once. */
function ensureThumb(item) {
  const name = thumbName(item);
  const file = thumbFile(name);
  if (fs.existsSync(file)) return file;
  fs.mkdirSync(THUMBS_DIR, { recursive: true });
  const source = path.join(ROOT, item.file);
  try {
    execFileSync("ffmpeg", ["-y", "-v", "error", "-ss", "5", "-i", source,
      "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "3", file], { timeout: 30000 });
  } catch (err) {
    console.error(`Thumbnail failed for ${item.id}: ${err.message}`);
    return null;
  }
  return fs.existsSync(file) ? file : null;
}

function serveThumb(req, res, urlPath) {
  let name;
  try {
    name = decodeURIComponent(urlPath.slice("/api/thumb/".length));
  } catch {
    return sendJson(res, 400, { error: "Bad URL encoding" });
  }
  if (!/^[A-Za-z0-9_-]+\.jpg$/.test(name)) {
    return sendJson(res, 403, { error: "Invalid thumbnail" });
  }
  const item = listAudioTracks().find((track) => thumbName(track) === name.replace(/\.jpg$/, ""));
  if (!item) return sendJson(res, 404, { error: "Track not found" });
  const file = ensureThumb(item);
  if (!file) return sendJson(res, 404, { error: "Thumbnail unavailable" });
  const stat = fs.statSync(file);
  res.writeHead(200, {
    "Content-Type": MIME[".jpg"],
    "Content-Length": stat.size,
    "Cache-Control": "public, max-age=86400",
  });
  if (req.method === "HEAD") return res.end();
  return fs.createReadStream(file).pipe(res);
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": MIME[".json"],
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(body);
}

function safePath(base, relative) {
  const target = path.resolve(base, relative);
  return target === base || target.startsWith(base + path.sep) ? target : null;
}

function serveMedia(req, res, urlPath) {
  let relative;
  try {
    relative = decodeURIComponent(urlPath.slice("/media/".length));
  } catch {
    return sendJson(res, 400, { error: "Bad URL encoding" });
  }
  const file = safePath(ROOT, relative);
  if (!file || path.extname(file).toLowerCase() !== ".mp4") {
    return sendJson(res, 403, { error: "Only local MP4s inside the project are served" });
  }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return sendJson(res, 404, { error: "File not found" });
  }

  const headers = {
    "Content-Type": MIME[".mp4"],
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  };
  const range = req.headers.range;
  if (!range) {
    res.writeHead(200, { ...headers, "Content-Length": stat.size });
    if (req.method === "HEAD") return res.end();
    return fs.createReadStream(file).pipe(res);
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match) {
    res.writeHead(416, { ...headers, "Content-Range": `bytes */${stat.size}` });
    return res.end();
  }
  let start = match[1] === "" ? null : Number(match[1]);
  let end = match[2] === "" ? null : Number(match[2]);
  if (start === null) {
    start = Math.max(0, stat.size - end);
    end = stat.size - 1;
  } else {
    end = end === null ? stat.size - 1 : Math.min(end, stat.size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= stat.size) {
    res.writeHead(416, { ...headers, "Content-Range": `bytes */${stat.size}` });
    return res.end();
  }
  res.writeHead(206, {
    ...headers,
    "Content-Range": `bytes ${start}-${end}/${stat.size}`,
    "Content-Length": end - start + 1,
  });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file, { start, end }).pipe(res);
}

function serveStatic(req, res, urlPath) {
  const clean = (urlPath === "/" ? "/index.html" : urlPath).replace(/^\/+/, "");
  let file = safePath(DIST, decodeURIComponent(clean));
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(DIST, "index.html");
  }
  if (!fs.existsSync(file)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("web/dist not found — run: npm run shorts:web (it builds first)");
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Cache-Control": "no-cache",
  });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).pipe(res);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) {
        reject(new Error("Request too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(new Error(`Invalid JSON: ${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    jobId: job.plan.jobId,
    channel: job.plan.channel,
    range: job.plan.range,
    seconds: job.plan.seconds,
    short: job.short || null,
    error: job.error || null,
    duplicate: Boolean(job.duplicate),
    createdAt: job.createdAt,
    finishedAt: job.finishedAt || null,
  };
}

function probeDurationAsync(file) {
  return new Promise((resolve, reject) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
      (err, stdout) => {
        if (err) return reject(new Error(`Cannot read video duration: ${err.message}`));
        const value = Number(String(stdout).trim());
        if (!Number.isFinite(value)) return reject(new Error("Cannot read video duration"));
        resolve(value);
      },
    );
  });
}

/** Start queued builds as worker slots free up. At most two encodes at once. */
function pumpClips() {
  while (activeBuilds < MAX_ACTIVE_BUILDS) {
    const job = clipJobs.find((item) => item.status === "queued");
    if (!job) return;
    job.status = "building";
    activeBuilds += 1;
    execFile(
      process.execPath,
      [WORKER, JSON.stringify(job.plan)],
      { maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        activeBuilds -= 1;
        if (err) {
          job.status = "failed";
          const detail = String(stderr || "").trim().split("\n").filter(Boolean).pop();
          job.error = detail || err.message;
        } else {
          try {
            job.short = stampCustomShort(job.plan);
            job.status = "done";
          } catch (stampErr) {
            job.status = "failed";
            job.error = stampErr.message;
          }
        }
        job.finishedAt = new Date().toISOString();
        pumpClips();
      },
    );
  }
}

function samePlan(a, b) {
  return (
    a.jobId === b.jobId &&
    a.channel === b.channel &&
    Number(a.start) === Number(b.start) &&
    Number(a.end) === Number(b.end)
  );
}

/** Find an already queued/built clip so repeated submits never duplicate it. */
function findExistingJob(plan) {
  const live = clipJobs.find((job) => samePlan(job.plan, plan) && job.status !== "failed");
  if (live) return { job: live, duplicate: true };

  const data = loadJobs();
  const job = data.find((item) => item.id === plan.jobId);
  const index = (job?.customShorts || []).findIndex(
    (item) =>
      item.channel === plan.channel &&
      Number(item.start) === plan.start &&
      Number(item.end) === plan.end,
  );
  if (index < 0) return null;

  const relative = path.relative(ROOT, job.customShorts[index].file).replace(/\\/g, "/");
  const short = {
    id: `${plan.jobId}:custom-${index + 1}`,
    jobId: plan.jobId,
    channel: plan.channel,
    range: plan.range,
    seconds: plan.seconds,
    file: relative,
    url: `/media/${relative.split("/").map(encodeURIComponent).join("/")}`,
    title: job.customShorts[index].title || plan.title,
  };
  return {
    job: {
      id: `built-${plan.jobId}-${plan.channel}-${plan.start}-${plan.end}`,
      status: "done",
      plan,
      short,
      error: null,
      duplicate: true,
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    },
    duplicate: true,
  };
}

async function enqueuePlan(plan) {
  const existing = findExistingJob(plan);
  if (existing) return existing;

  const duration = await probeDurationAsync(plan.source);
  if (plan.end > duration + 0.5) {
    throw new Error(`Range ends after the ${plan.channel} video (${stampTime(Math.floor(duration))})`);
  }
  const job = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    status: "queued",
    plan,
    short: null,
    error: null,
    createdAt: new Date().toISOString(),
    finishedAt: null,
  };
  clipJobs.push(job);
  return { job, duplicate: false };
}

async function handleCustomShort(req, res) {
  try {
    const body = await readJson(req);
    const plan = prepareCustomShort(body);
    const primary = await enqueuePlan(plan);
    const jobs = [primary.job];
    const skipped = [];

    if (body.syncOtherChannel === true) {
      const other = plan.channel === "main" ? "teenage" : "main";
      try {
        const siblingPlan = prepareCustomShort({ ...body, channel: other });
        jobs.push((await enqueuePlan(siblingPlan)).job);
      } catch (err) {
        skipped.push({ channel: other, reason: err.message });
      }
    }

    sendJson(res, 200, {
      ok: true,
      job: publicJob(primary.job),
      jobs: jobs.map(publicJob),
      skipped,
    });
    pumpClips();
  } catch (err) {
    sendJson(res, 400, { error: err.message });
  }
}

/**
 * Set (or clear) the persistent rank for one custom Short. This is not an
 * upload queue: both selectors read the same rank, and each one ignores it
 * after that Short has been posted on its own platform.
 *
 * When setting a rank, any other pending custom Short already at that rank or
 * higher is shifted up by 1 to make room (1 stays highest).
 */
function applyShortRank(key, rank) {
  const parsed = parseCustomKey(key);
  if (!parsed) {
    const err = new Error("Expected a key like <naatId>:custom-<number>");
    err.status = 400;
    throw err;
  }
  const posted = instagramPosted();
  let result = null;
  updateQueue((data) => {
    let changed = false;
    let target = null;
    let targetJob = null;

    for (const job of data.jobs || []) {
      (job.customShorts || []).forEach((custom, index) => {
        const customKey = `${job.id}:custom-${index + 1}`;
        if (customKey === key) {
          target = custom;
          targetJob = job;
        }
      });
    }

    if (!target) {
      const err = new Error("Custom Short not found");
      err.status = 404;
      throw err;
    }

    const done = customShortDone(target, key, posted);
    if (done && rank !== null) {
      const err = new Error("Already uploaded — rank is no longer editable");
      err.status = 409;
      throw err;
    }

    const oldRank = normalizeShortRank(target.shortRank, target.priorityShort);
    if (oldRank === rank) {
      result = { key, shortRank: rank };
      return false;
    }

    if (rank !== null) {
      for (const job of data.jobs || []) {
        let jobChanged = false;
        (job.customShorts || []).forEach((custom, index) => {
          const customKey = `${job.id}:custom-${index + 1}`;
          if (customKey === key) return;
          const customDone = customShortDone(custom, customKey, posted);
          if (customDone) return;
          const current = normalizeShortRank(custom.shortRank, custom.priorityShort);
          if (current !== null && current >= rank && current < 9999) {
            custom.shortRank = current + 1;
            custom.rankSetAt = new Date().toISOString();
            delete custom.priorityShort;
            delete custom.prioritySetAt;
            jobChanged = true;
            changed = true;
          }
        });
        if (jobChanged) job.updatedAt = new Date().toISOString();
      }
    }

    delete target.priorityShort;
    delete target.prioritySetAt;
    if (rank === null) {
      delete target.shortRank;
      delete target.rankSetAt;
    } else {
      target.shortRank = rank;
      target.rankSetAt = new Date().toISOString();
    }
    targetJob.updatedAt = new Date().toISOString();
    changed = true;
    result = { key, shortRank: rank };
    return changed;
  });

  return { ok: true, ...result };
}

/**
 * Set a starting rank for an ordered group of custom Shorts. The first key gets
 * startRank, the next startRank + 1, and so on. Other pending ranks at or above
 * the starting rank are shifted up by the group size to make room.
 */
function applyShortRankGroup(keys, startRank) {
  if (startRank === null) {
    const err = new Error("A starting rank from 1 to 9999 is required");
    err.status = 400;
    throw err;
  }
  const orderedKeys = [...new Set((Array.isArray(keys) ? keys : [keys]).filter(Boolean).map(String))];
  if (!orderedKeys.length) {
    const err = new Error("No custom Short keys supplied");
    err.status = 400;
    throw err;
  }
  for (const key of orderedKeys) {
    if (!parseCustomKey(key)) {
      const err = new Error("Expected keys like <naatId>:custom-<number>");
      err.status = 400;
      throw err;
    }
  }
  if (startRank + orderedKeys.length - 1 > 9999) {
    const err = new Error("Rank range must stay within 1 to 9999");
    err.status = 400;
    throw err;
  }

  const posted = instagramPosted();
  let result = null;
  updateQueue((data) => {
    const byKey = new Map();
    for (const job of data.jobs || []) {
      (job.customShorts || []).forEach((custom, index) => {
        byKey.set(`${job.id}:custom-${index + 1}`, { job, custom });
      });
    }

    const targets = [];
    for (const key of orderedKeys) {
      const entry = byKey.get(key);
      if (!entry) {
        const err = new Error(`Custom Short not found: ${key}`);
        err.status = 404;
        throw err;
      }
      if (customShortDone(entry.custom, key, posted)) {
        const err = new Error(`Already uploaded — rank is no longer editable: ${key}`);
        err.status = 409;
        throw err;
      }
      targets.push(entry);
    }

    const targetKeys = new Set(orderedKeys);
    let changed = false;
    for (const [key, { job, custom }] of byKey) {
      if (targetKeys.has(key) || customShortDone(custom, key, posted)) continue;
      const current = normalizeShortRank(custom.shortRank, custom.priorityShort);
      if (current !== null && current >= startRank && current < 9999) {
        custom.shortRank = Math.min(9999, current + orderedKeys.length);
        custom.rankSetAt = new Date().toISOString();
        delete custom.priorityShort;
        delete custom.prioritySetAt;
        job.updatedAt = new Date().toISOString();
        changed = true;
      }
    }

    targets.forEach(({ job, custom }, index) => {
      delete custom.priorityShort;
      delete custom.prioritySetAt;
      custom.shortRank = startRank + index;
      custom.rankSetAt = new Date().toISOString();
      job.updatedAt = new Date().toISOString();
      changed = true;
    });

    if (!changed) {
      result = { ok: true, keys: orderedKeys, count: orderedKeys.length };
      return false;
    }
    result = {
      ok: true,
      keys: orderedKeys,
      startRank,
      endRank: startRank + orderedKeys.length - 1,
      count: orderedKeys.length,
    };
    return true;
  });

  return result;
}

/** Set queue priority for full YouTube uploads (1 = highest). */
async function handleYoutubeUploadRank(req, res) {
  try {
    const body = await readJson(req);
    const id = String(body.id || body.jobId || "").trim();
    const sourceVariant = String(body.variant || body.channel || "main").trim();
    const raw = body.rank;
    const rankText = raw === null || raw === undefined ? "" : String(raw).trim();
    const rank = !rankText || ["0", "reset", "clear", "none"].includes(rankText.toLowerCase())
      ? null
      : Number(rankText);
    if (!id) throw Object.assign(new Error("A queue job id is required"), { status: 400 });
    if (!["main", "teenage"].includes(sourceVariant)) {
      throw Object.assign(new Error("Variant must be main or teenage"), { status: 400 });
    }
    if (rank !== null && (!Number.isInteger(rank) || rank < 1 || rank > 9999)) {
      throw Object.assign(new Error("Rank must be a whole number from 1 to 9999, or blank/0 to reset"), { status: 400 });
    }
    const channels = body.syncOther ? ["main", "teenage"] : [sourceVariant];
    const fields = { main: "teenNoExplanationUploadRank", teenage: "teenYoutubeUploadRank" };
    const result = updateQueue((data) => {
      const target = (data.jobs || []).find((job) => job.id === id);
      if (!target) throw Object.assign(new Error(`No queue job with id ${id}`), { status: 404 });
    for (const ch of channels) {
        const uploaded = ch === "main" ? target.teenNoExplanationYoutubeUrl : target.teenYoutubeUrl;
        const video = ch === "main" ? target.videoOutput : target.teenVideoOutput;
        if (uploaded) throw Object.assign(new Error(`${ch} video is already uploaded; its rank cannot be changed`), { status: 409 });
        if (!video || !fs.existsSync(video)) {
          throw Object.assign(new Error(`No local ${ch} full video is available for ${id}`), { status: 409 });
        }
      }
      const updatedAt = new Date().toISOString();
      if (rank === null) {
        for (const ch of channels) delete target[fields[ch]];
      } else {
        for (const ch of channels) {
          for (const job of data.jobs || []) {
            if (
              job.id === id ||
              (ch === "main" ? job.teenNoExplanationYoutubeUrl : job.teenYoutubeUrl)
            ) continue;
            const field = fields[ch];
            const current = Number(job[field]);
            if (Number.isInteger(current) && current >= rank && current < 9999) {
              job[field] = current + 1;
              job.updatedAt = updatedAt;
            }
          }
          target[fields[ch]] = rank;
        }
      }
      target.updatedAt = updatedAt;
      return { ok: true, id, rank, channels };
    });
    return sendJson(res, 200, result);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
}

async function handleShortRank(req, res) {
  try {
    const body = await readJson(req);
    let raw = body.rank ?? body.value;
    if (raw === undefined && typeof body.priority === "boolean") raw = body.priority ? 1 : null;
    const rank = parseShortRank(raw);
    return sendJson(res, 200, applyShortRank(body.key || body.id, rank));
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
}

async function handleShortRankGroup(req, res) {
  try {
    const body = await readJson(req);
    const keys = Array.isArray(body.keys)
      ? body.keys
      : [body.keys || body.key || body.id].filter(Boolean);
    const rank = parseShortRank(body.rank ?? body.startRank ?? body.value);
    return sendJson(res, 200, applyShortRankGroup(keys, rank));
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
}

/** Backward-compatible alias: priority true -> rank 1, false -> cleared. */
async function handlePriorityShort(req, res) {
  try {
    const body = await readJson(req);
    const rank = body.priority === false ? null : 1;
    return sendJson(res, 200, applyShortRank(body.key || body.id, rank));
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
}

/** Only one Instagram browser session may run at a time. */
function runningInstagramForce() {
  for (const job of instagramForceJobs.values()) {
    if (job.state === "running") return job;
  }
  return null;
}

function sendInstagramForceStatus(res) {
  return sendJson(res, 200, { jobs: [...instagramForceJobs.values()] });
}

function runningYoutubeForce(channel = null) {
  for (const job of youtubeForceJobs.values()) {
    if (job.state === "running" && (!channel || job.channel === channel)) return job;
  }
  return null;
}

function sendYoutubeForceStatus(res) {
  return sendJson(res, 200, { jobs: [...youtubeForceJobs.values()] });
}

/** Web button: force a real YouTube upload for a full video job, right now. */
async function handleYoutubeForce(req, res) {
  try {
    const body = await readJson(req);
    const id = String(body.id || body.jobId || "").trim();
    const sourceVariant = String(body.variant || body.channel || "main").trim();
    if (!id) {
      const err = new Error("A job id is required");
      err.status = 400;
      throw err;
    }
    if (!["main", "teenage", "both"].includes(sourceVariant)) {
      const err = new Error("Variant must be main, teenage, or both");
      err.status = 400;
      throw err;
    }
    const running = runningYoutubeForce("teenage");
    if (running) {
      const err = new Error(`A YouTube upload is already running on the Teenage Voice channel (${running.id}/${running.variant})`);
      err.status = 409;
      throw err;
    }
    let jobData = null;
    try {
      const data = JSON.parse(fs.readFileSync(JOBS_FILE, "utf-8"));
      jobData = (data.jobs || []).find((j) => j.id === id) || null;
    } catch {}
    if (!jobData) {
      const err = new Error(`No job with id ${id}`);
      err.status = 404;
      throw err;
    }

    const key = `${id}:${sourceVariant}`;
    const startedAt = new Date().toISOString();
    const logName = `youtube-force-${Date.now()}-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}.log`;
    const logPath = path.join(ROOT, "queue", "logs", logName);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const fd = fs.openSync(logPath, "a");
    const job = {
      key,
      id,
      channel: "teenage",
      variant: sourceVariant,
      state: "running",
      startedAt,
      log: path.relative(ROOT, logPath).replace(/\\/g, "/"),
    };
    youtubeForceJobs.set(key, job);

    const child = spawn(
      process.execPath,
      sourceVariant === "both"
        ? [FORCE_UPLOAD_BOTH, id]
        : [UPLOAD_QUEUE_VIDEO, id, "--channel", "teenage", "--variant", sourceVariant, "--confirm", "--force"],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          NODE_PATH: [process.env.NODE_PATH, INSTAGRAM_MODULES].filter(Boolean).join(path.delimiter),
        },
        detached: true,
        stdio: ["ignore", fd, fd],
      },
    );
    job.pid = child.pid;

    let closed = false;
    const closeLog = () => {
      if (!closed) {
        closed = true;
        try {
          fs.closeSync(fd);
        } catch {
          /* already closed */
        }
      }
    };
    const finish = (state, extra = {}) => {
      closeLog();
      youtubeForceJobs.set(key, {
        ...youtubeForceJobs.get(key),
        state,
        finishedAt: new Date().toISOString(),
        ...extra,
      });
    };
    child.on("error", (err) => finish("error", { error: err.message }));
    child.on("exit", (code, signal) => {
      if (code === 0) {
        finish("done", { exitCode: 0 });
        return;
      }
      finish("error", {
        exitCode: code,
        signal,
        error: signal ? `exited with signal ${signal}` : `exited with code ${code}`,
      });
    });
    child.unref();

    return sendJson(res, 200, { ok: true, job: youtubeForceJobs.get(key) });
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
}

/** Web button: start a real Instagram upload for one existing Short, right now. */
async function handleInstagramForce(req, res) {
  try {
    const body = await readJson(req);
    const key = String(body.key || body.id || "").trim();
    if (!key) {
      const err = new Error("A Short key is required");
      err.status = 400;
      throw err;
    }
    const running = runningInstagramForce();
    if (running) {
      const err = new Error(`Another Instagram upload is already running (${running.key})`);
      err.status = 409;
      throw err;
    }
    const existing = reels.collectShorts().find((item) => item.key === key);
    if (!existing) {
      const err = new Error(`No existing Short with key ${key}`);
      err.status = 404;
      throw err;
    }
    if (existing.channel !== "main") {
      const err = new Error("Instagram is main-only; teenage Shorts cannot be posted there");
      err.status = 409;
      throw err;
    }
    const short = reels.selectShorts({ key, count: 1, force: true })[0];

    const startedAt = new Date().toISOString();
    const logName = `instagram-force-${Date.now()}-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}.log`;
    const logPath = path.join(ROOT, "queue", "logs", logName);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const fd = fs.openSync(logPath, "a");
    const job = {
      key,
      state: "running",
      startedAt,
      log: path.relative(ROOT, logPath).replace(/\\/g, "/"),
    };
    instagramForceJobs.set(key, job);

    const child = spawn(
      process.execPath,
      [INSTAGRAM_BOT, "--upload", `--key=${key}`, "--force"],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          NODE_PATH: [process.env.NODE_PATH, INSTAGRAM_MODULES].filter(Boolean).join(path.delimiter),
        },
        detached: true,
        stdio: ["ignore", fd, fd],
      },
    );
    job.pid = child.pid;

    let closed = false;
    const closeLog = () => {
      if (!closed) {
        closed = true;
        try {
          fs.closeSync(fd);
        } catch {
          /* already closed */
        }
      }
    };
    const finish = (state, extra = {}) => {
      closeLog();
      instagramForceJobs.set(key, {
        ...instagramForceJobs.get(key),
        state,
        finishedAt: new Date().toISOString(),
        ...extra,
      });
    };
    child.on("error", (err) => {
      try {
        fs.writeSync(fd, `\nFailed to start: ${err.message}\n`);
      } catch {
        /* log already closed */
      }
      finish("failed", { error: err.message });
    });
    child.on("exit", (code, signal) => {
      finish(code === 0 ? "done" : "failed", { exitCode: code, signal });
    });
    child.unref();

    return sendJson(res, 200, { ok: true, job: instagramForceJobs.get(key) });
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
}

function sendClipJobs(res) {
  return sendJson(res, 200, { jobs: clipJobs.map(publicJob) });
}

/** All custom Short records: persisted files from every naat + live build jobs. */
function listCustomDocuments() {
  clearCompletedRanks();
  const jobs = loadJobs();
  const titleById = new Map(jobs.map((job) => [job.id, job.title || job.id]));
  const igPosted = instagramPosted();
  const documents = [];

  for (const short of listShorts()) {
    if (!short.key.startsWith("custom")) continue;
    documents.push({
      id: short.id,
      jobId: short.jobId,
      naat: short.title,
      channel: short.channel,
      range: short.label.replace(/^Custom\s+/, ""),
      status: short.uploaded ? "uploaded" : "done",
      uploaded: Boolean(short.uploaded),
      youtubeUrl: short.youtubeUrl,
      fullVideoUrl: short.fullVideoUrl || null,
      shortRank: short.shortRank ?? null,
      priorityShort: Boolean(short.priorityShort),
      youtubeUploaded: Boolean(short.uploaded),
      instagramUploaded: Boolean(igPosted[short.id]?.uploadedAt),
      instagramTitle: short.instagramTitle || "",
      url: short.url,
      file: short.file,
      bytes: short.bytes,
      modified: short.modified,
      local: true,
      error: null,
    });
  }

  // Live jobs that haven't been stamped into jobs.json yet (or failed).
  for (const job of clipJobs) {
    if (job.status === "done" && job.short) continue;
    const p = job.plan;
    documents.push({
      id: job.id,
      jobId: p.jobId,
      naat: titleById.get(p.jobId) || p.jobId,
      channel: p.channel,
      range: p.range,
      seconds: p.seconds,
      status: job.status,
      uploaded: false,
      youtubeUrl: null,
      fullVideoUrl: null,
      shortRank: null,
      priorityShort: false,
      youtubeUploaded: false,
      instagramUploaded: false,
      url: null,
      file: path.relative(ROOT, p.output).replace(/\\/g, "/"),
      bytes: null,
      modified: job.createdAt,
      local: true,
      error: job.error || null,
    });
  }

  documents.sort((a, b) => String(b.modified || "").localeCompare(String(a.modified || "")));

  const counts = { total: documents.length, queued: 0, building: 0, done: 0, uploaded: 0, failed: 0 };
  for (const doc of documents) if (doc.status in counts) counts[doc.status] += 1;

  const naatMap = new Map();
  for (const doc of documents) {
    const entry = naatMap.get(doc.jobId) || { id: doc.jobId, title: doc.naat, count: 0 };
    entry.count += 1;
    naatMap.set(doc.jobId, entry);
  }
  const naats = [...naatMap.values()].sort((a, b) => a.title.localeCompare(b.title));

  return { documents, naats, counts };
}

async function handleInstagramTitle(req, res) {
  try {
    const body = await readJson(req);
    const key = String(body.key || body.id || "").trim();
    const parsed = parseCustomKey(key);
    if (!parsed) throw Object.assign(new Error("Expected a custom clip key like <naatId>:custom-1"), { status: 400 });
    let title = String(body.title ?? "").replace(/\s+/g, " ").trim();
    title = title.replace(/^\[No Explanation\]\s*/i, "");
    if (title.length > 160) {
      throw Object.assign(new Error("Instagram title must be 160 characters or fewer"), { status: 400 });
    }
    const posted = instagramPosted();
    if (posted[key]?.uploadedAt) {
      throw Object.assign(new Error("This Reel is already posted; its Instagram title can no longer be changed"), { status: 409 });
    }
    const result = updateQueue((data) => {
      const job = (data.jobs || []).find((entry) => entry.id === parsed.jobId);
      const custom = job?.customShorts?.[parsed.index];
      if (!custom) throw Object.assign(new Error(`Custom clip not found: ${key}`), { status: 404 });
      if ((custom.channel || "main") !== "main") {
        throw Object.assign(new Error("Instagram title can only be set for main-channel clips"), { status: 409 });
      }
      if (title) custom.instagramTitle = title;
      else delete custom.instagramTitle;
      job.updatedAt = new Date().toISOString();
      return { ok: true, key, title: custom.instagramTitle || "", prefix: "[No Explanation]" };
    });
    return sendJson(res, 200, result);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
}

async function handleInstagramSettings(req, res) {
  try {
    const body = await readJson(req);
    const settings = reels.saveSettings({
      reelsPerDay: body.reelsPerDay,
      minGapHours: body.minGapHours,
    });
    return sendJson(res, 200, {
      ok: true,
      ...settings,
      posting: reels.postingStatus(),
    });
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
  if (urlPath === "/api/youtube-auto" && req.method === "GET") {
    return sendJson(res, 200, youtubeAuto.loadSettings());
  }
  if (urlPath === "/api/youtube-auto" && req.method === "POST") {
    return void handleYoutubeAuto(req, res);
  }
  if (urlPath === "/api/shorts" || urlPath === "/api/library") {
    return sendJson(res, 200, {
      shorts: listShorts(),
      audio: listAudioTracks(),
      customJobs: clipJobs.map(publicJob),
      customDocs: listCustomDocuments(),
    });
  }
  if (urlPath === "/api/custom-documents" && req.method === "GET") {
    return sendJson(res, 200, listCustomDocuments());
  }
  if (urlPath === "/api/custom-shorts" && req.method === "GET") {
    return sendClipJobs(res);
  }
  if (urlPath === "/api/custom-short" && req.method === "POST") {
    return void handleCustomShort(req, res);
  }
  if (urlPath === "/api/youtube-upload-rank" && req.method === "POST") {
    return void handleYoutubeUploadRank(req, res);
  }
  if (urlPath === "/api/short-rank" && req.method === "POST") {
    return void handleShortRank(req, res);
  }
  if (urlPath === "/api/instagram-title" && req.method === "POST") {
    return void handleInstagramTitle(req, res);
  }
  if (urlPath === "/api/short-rank-group" && req.method === "POST") {
    return void handleShortRankGroup(req, res);
  }
  if (urlPath === "/api/priority-short" && req.method === "POST") {
    return void handlePriorityShort(req, res);
  }
  if (urlPath === "/api/youtube-force" && req.method === "POST") {
    return void handleYoutubeForce(req, res);
  }
  if (urlPath === "/api/youtube-force" && req.method === "GET") {
    return sendYoutubeForceStatus(res);
  }
  if (urlPath === "/api/instagram-settings" && req.method === "GET") {
    const saved = reels.loadSettings();
    return sendJson(res, 200, {
      reelsPerDay: saved.reelsPerDay ?? reels.dailyLimit(),
      minGapHours: saved.minGapHours ?? Number((reels.minimumGapMs() / 3_600_000).toFixed(2)),
      saved: saved.reelsPerDay !== null || saved.minGapHours !== null,
      updatedAt: saved.updatedAt,
      posting: reels.postingStatus(),
    });
  }
  if (urlPath === "/api/instagram-settings" && req.method === "POST") {
    return void handleInstagramSettings(req, res);
  }
  if (urlPath === "/api/instagram-force" && req.method === "POST") {
    return void handleInstagramForce(req, res);
  }
  if (urlPath === "/api/instagram-force" && req.method === "GET") {
    return sendInstagramForceStatus(res);
  }
  if (urlPath.startsWith("/api/thumb/")) return serveThumb(req, res, urlPath);
  if (urlPath.startsWith("/media/")) return serveMedia(req, res, urlPath);
  return serveStatic(req, res, urlPath);
});

async function handleYoutubeAuto(req, res) {
  try {
    const body = await readJson(req);
    const settings = youtubeAuto.saveSettings(body.enabled);
    return sendJson(res, 200, { ok: true, ...settings });
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
}

server.listen(PORT, HOST, () => {
  console.log(`Naat Shorts player: http://${HOST}:${PORT}`);
  console.log(`Serving ${listShorts().length} local Short(s) from queue/jobs.json`);
});

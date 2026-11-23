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
const { execFileSync, execFile } = require("child_process");
const { prepareCustomShort, stampCustomShort, stampTime } = require("./lib/custom-short-local.cjs");

const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, "web", "dist");
const JOBS_FILE = path.join(ROOT, "queue", "jobs.json");
const THUMBS_DIR = path.join(ROOT, "queue", "thumbs");
const PORT = Number(process.env.PORT || 8787);
const HOST = "127.0.0.1";
const WORKER = path.join(__dirname, "lib", "custom-short-worker.cjs");
const MAX_ACTIVE_BUILDS = 2;

// In-memory build queue. Jobs are accepted instantly and encoded in workers.
const clipJobs = [];
let activeBuilds = 0;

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
      ["main", job.videoOutput, job.youtubeUrl],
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

function sendClipJobs(res) {
  return sendJson(res, 200, { jobs: clipJobs.map(publicJob) });
}

/** All custom Short records: persisted files from every naat + live build jobs. */
function listCustomDocuments() {
  const jobs = loadJobs();
  const titleById = new Map(jobs.map((job) => [job.id, job.title || job.id]));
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

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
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
  if (urlPath.startsWith("/api/thumb/")) return serveThumb(req, res, urlPath);
  if (urlPath.startsWith("/media/")) return serveMedia(req, res, urlPath);
  return serveStatic(req, res, urlPath);
});

server.listen(PORT, HOST, () => {
  console.log(`Naat Shorts player: http://${HOST}:${PORT}`);
  console.log(`Serving ${listShorts().length} local Short(s) from queue/jobs.json`);
});

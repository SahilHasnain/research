#!/usr/bin/env node
/**
 * Custom Short helpers for the web player.
 *
 * The work is split on purpose:
 *   prepareCustomShort()  - cheap validation + path resolution (server process)
 *   buildCustomShortFile()- the blocking ffmpeg encode (worker process)
 *   stampCustomShort()    - queue/jobs.json update (server process, after build)
 *
 * That lets the server accept many requests instantly and run encodes in the
 * background instead of blocking its event loop. Sources and branding match
 * scripts/custom-short.cjs; nothing here talks to YouTube.
 */
const fs = require("fs");
const path = require("path");
const { buildClip } = require("./shorts.cjs");

const ROOT = path.join(__dirname, "..", "..");
const QUEUE_PATH = path.join(ROOT, "queue", "jobs.json");
const CUT_DIR = path.join(ROOT, "cut");

const CHANNELS = {
  main: { field: "videoOutput", prefix: "[No Explanation]" },
  teenage: { field: "teenVideoOutput", prefix: "[Teenage Voice]" },
};

function loadQueue() {
  return JSON.parse(fs.readFileSync(QUEUE_PATH, "utf-8"));
}

function saveQueue(data) {
  fs.writeFileSync(QUEUE_PATH, JSON.stringify(data, null, 2));
}

/** Accept 5:33, 05:33, 1:05:33 or 333 (seconds). */
function parseTime(text) {
  const raw = String(text ?? "").trim();
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(raw)) return null;
  const parts = raw.split(":").map(Number);
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) {
    if (parts[1] > 59) return null;
    return parts[0] * 60 + parts[1];
  }
  if (parts[1] > 59 || parts[2] > 59) return null;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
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

/** Validate and resolve everything without running ffmpeg. */
function prepareCustomShort({ jobId, channel, start, end }) {
  const cfg = CHANNELS[channel];
  if (!cfg) throw new Error("Channel must be main or teenage");
  if (!jobId) throw new Error("Missing jobId");

  const from = typeof start === "number" ? start : parseTime(start);
  const to = typeof end === "number" ? end : parseTime(end);
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    throw new Error("Use a time like 5:33 for both start and end");
  }
  if (from < 0 || to - from < 2 || to - from > 180) {
    throw new Error("Clip must be 2-180 seconds and start at 0 or later");
  }

  const data = loadQueue();
  const job = data.jobs.find((j) => j.id === jobId);
  if (!job) throw new Error(`No job with id ${jobId}`);
  const source = job[cfg.field];
  if (!source || !fs.existsSync(source)) {
    throw new Error(`No local ${channel} video for this track`);
  }

  const label = `${stampTime(from)}-${stampTime(to)}`;
  const track = String(job.title || job.id).replace(/\s+/g, " ").trim();
  // Channel must be in the filename: main and teenage share the same range and
  // must never reuse each other's encoded file.
  const outputName = `${job.id} - ${track} - ${channel} custom ${safeName(from)}-${safeName(to)}.mp4`
    .replace(/[<>:"|?*]/g, "_");

  return {
    jobId,
    channel,
    start: from,
    end: to,
    range: label,
    seconds: Math.round(to - from),
    source,
    output: path.join(CUT_DIR, outputName),
    title: `${cfg.prefix} ${track} | Short ${label}`.slice(0, 100),
  };
}

/** Only called inside a background worker — this is the slow part. */
function buildCustomShortFile(plan) {
  if (!fs.existsSync(plan.output)) {
    buildClip(plan.source, plan.start, plan.end, plan.output, plan.channel);
  }
  return plan.output;
}

/** Called in the server after the worker finishes; serialises queue writes. */
function stampCustomShort(plan) {
  const data = loadQueue();
  const job = data.jobs.find((j) => j.id === plan.jobId);
  if (!job) throw new Error(`No job with id ${plan.jobId}`);

  const existing = job.customShorts || [];
  let index = existing.findIndex(
    (item) =>
      item.channel === plan.channel &&
      Number(item.start) === plan.start &&
      Number(item.end) === plan.end,
  );
  if (index < 0) {
    job.customShorts = [
      ...existing,
      {
        channel: plan.channel,
        source: plan.jobId,
        range: plan.range,
        start: plan.start,
        end: plan.end,
        file: plan.output,
        local: true,
        title: plan.title,
      },
    ];
    index = job.customShorts.length - 1;
    job.updatedAt = new Date().toISOString();
    saveQueue(data);
  }

  const relative = path.relative(ROOT, plan.output).replace(/\\/g, "/");
  return {
    id: `${plan.jobId}:custom-${index + 1}`,
    jobId: plan.jobId,
    channel: plan.channel,
    range: plan.range,
    seconds: plan.seconds,
    file: relative,
    url: `/media/${relative.split("/").map(encodeURIComponent).join("/")}`,
    title: plan.title,
  };
}

/** One-shot convenience build (kept for non-server callers). */
function buildLocalCustomShort(body) {
  const plan = prepareCustomShort(body);
  buildCustomShortFile(plan);
  return stampCustomShort(plan);
}

module.exports = {
  buildLocalCustomShort,
  prepareCustomShort,
  buildCustomShortFile,
  stampCustomShort,
  parseTime,
  stampTime,
};

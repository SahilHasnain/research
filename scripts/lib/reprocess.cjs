/**
 * Prepare already-uploaded jobs for a LOCAL reprocess with an updated AI model.
 *
 * Only derived files are removed (detection JSON, MP3, cut video, teenage
 * video). YouTube URLs, receipts and comment states are deliberately kept —
 * this workflow never uploads or comments, it just regenerates the local
 * deliverables with the new model.
 *
 * The id list is persisted in queue/reprocess.json so the processor can be
 * interrupted and resumed; an id is removed only after its job is rebuilt.
 */
const fs = require("fs");
const path = require("path");
const { shortPaths } = require("./shorts.cjs");

const ROOT = path.join(__dirname, "..", "..");
const QUEUE_PATH = path.join(ROOT, "queue", "jobs.json");
const LIST_PATH = path.join(ROOT, "queue", "reprocess.json");
const DL_DIR = path.join(ROOT, "download");
const CUT_DIR = path.join(ROOT, "cut");

function load() {
  return JSON.parse(fs.readFileSync(QUEUE_PATH, "utf-8"));
}

function save(data) {
  fs.mkdirSync(path.dirname(QUEUE_PATH), { recursive: true });
  fs.writeFileSync(QUEUE_PATH, JSON.stringify(data, null, 2));
}

function loadList() {
  try {
    const raw = JSON.parse(fs.readFileSync(LIST_PATH, "utf-8"));
    return { ids: Array.isArray(raw?.ids) ? raw.ids : [], updatedAt: raw?.updatedAt };
  } catch {
    return { ids: [] };
  }
}

function writeList(ids) {
  fs.mkdirSync(path.dirname(LIST_PATH), { recursive: true });
  fs.writeFileSync(LIST_PATH, JSON.stringify({ ids, updatedAt: new Date().toISOString() }, null, 2));
}

/** Remove one file if present, ignoring "already gone". */
function removeIfExists(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Mark jobs for reprocessing: drop their cached model output so the normal
 * processor re-downloads audio, re-detects, re-cuts and rebuilds the teen MP4.
 * Upload/comment state is untouched.
 */
function prepare(ids) {
  const data = load();
  const picked = [];

  for (const id of ids) {
    const job = data.jobs.find((j) => j.id === id);
    if (!job) {
      console.warn(`[${id}] not in the queue — skipped`);
      continue;
    }

    // Shorts are derived from the cut/teen videos, so they must be rebuilt too.
    const derivedShorts = [job.videoOutput, job.teenVideoOutput]
      .filter(Boolean)
      .flatMap((video) => Object.values(shortPaths(video)));

    const removed = [];
    for (const file of [
      ...derivedShorts,
      job.shortStartPath,
      job.shortEndPath,
      job.teenShortStartPath,
      job.teenShortEndPath,
      path.join(DL_DIR, `${id}.mp3`),
      path.join(DL_DIR, `${id}.detect.json`),
      job.videoOutput,
      job.teenVideoOutput,
      job.title ? path.join(CUT_DIR, `${id} - ${job.title}.mp4`) : null,
      job.title ? path.join(CUT_DIR, `${id} - ${job.title} [teenage voice].mp4`) : null,
      job.output,
    ]) {
      if (file && removeIfExists(file)) removed.push(path.basename(file));
    }

    // Clear every derived field; JSON.stringify drops undefined keys. Keep the
    // YouTube URLs/receipts, thumbnails and comment statuses as they are.
    Object.assign(job, {
      status: "pending",
      detPath: undefined,
      videoOutput: undefined,
      teenVideoOutput: undefined,
      shortStartPath: undefined,
      shortEndPath: undefined,
      teenShortStartPath: undefined,
      teenShortEndPath: undefined,
      output: undefined,
      segments: undefined,
      removedSeconds: undefined,
      keptSeconds: undefined,
      noExplanationSegments: undefined,
      pipelineError: undefined,
      uploadError: undefined,
      teenUploadError: undefined,
      updatedAt: new Date().toISOString(),
    });

    picked.push(id);
    console.log(
      `[${id}] queued for reprocess${removed.length ? ` — removed: ${removed.join(", ")}` : " (no cached artifacts)"}`,
    );
  }

  save(data);
  writeList(picked);
  return picked;
}

/** Called after a job's local deliverables have been rebuilt. */
function markDone(id) {
  const list = loadList();
  writeList(list.ids.filter((x) => x !== id));
}

module.exports = { load, save, loadList, writeList, prepare, markDone };

/**
 * Atomic, lock-guarded read-modify-write for queue/jobs.json.
 *
 * Multiple processes write jobs.json (process-queue, upload-queue-video,
 * comment scripts, shorts server). A plain read/write races; this helper uses
 * an advisory lock file plus atomic temp+rename saves.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const QUEUE_PATH = path.join(ROOT, "queue", "jobs.json");
const LOCK_PATH = QUEUE_PATH + ".lock";
const LOCK_STALE_MS = 30_000;
const LOCK_RETRY_MS = 50;
const LOCK_TIMEOUT_MS = 30_000;

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function ensureDir() {
  fs.mkdirSync(path.dirname(QUEUE_PATH), { recursive: true });
}

function lockInfo() {
  try {
    const raw = JSON.parse(fs.readFileSync(LOCK_PATH, "utf-8"));
    return raw && typeof raw === "object" ? raw : null;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function acquireLock() {
  ensureDir();
  const start = Date.now();
  while (true) {
    try {
      fs.writeFileSync(
        LOCK_PATH,
        JSON.stringify({ pid: process.pid, at: Date.now() }),
        { flag: "wx" },
      );
      return;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(LOCK_PATH);
        const info = lockInfo();
        const age = Date.now() - st.mtimeMs;
        const stale = age > LOCK_STALE_MS && !pidAlive(info?.pid);
        if (stale) {
          try { fs.unlinkSync(LOCK_PATH); } catch {}
          continue;
        }
      } catch {}
      if (Date.now() - start > LOCK_TIMEOUT_MS) {
        throw new Error(`Timed out waiting for jobs.json lock: ${LOCK_PATH}`);
      }
      sleep(LOCK_RETRY_MS);
    }
  }
}

function releaseLock() {
  try {
    const info = lockInfo();
    if (!info || info.pid === process.pid) fs.unlinkSync(LOCK_PATH);
  } catch {}
}

function loadUnlocked() {
  try {
    return JSON.parse(fs.readFileSync(QUEUE_PATH, "utf-8"));
  } catch {
    return { jobs: [] };
  }
}

function saveUnlocked(data) {
  ensureDir();
  const tmp = `${QUEUE_PATH}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, QUEUE_PATH);
}

function load() {
  acquireLock();
  try {
    return loadUnlocked();
  } finally {
    releaseLock();
  }
}

function save(data) {
  acquireLock();
  try {
    saveUnlocked(data);
  } finally {
    releaseLock();
  }
}

/** Atomically read-modify-write. fn receives (data) and may mutate it. */
function update(fn) {
  acquireLock();
  try {
    const data = loadUnlocked();
    const result = fn(data);
    saveUnlocked(data);
    return result;
  } finally {
    releaseLock();
  }
}

/** Update one job by id. fn receives (job, data). Returns fn result. */
function updateJob(id, fn) {
  return update((data) => {
    const job = data.jobs.find((j) => j.id === id);
    if (!job) return undefined;
    return fn(job, data);
  });
}

function stamp(id, status, extra = {}) {
  return updateJob(id, (job) => {
    Object.assign(job, { status, updatedAt: new Date().toISOString() }, extra);
    return job;
  });
}

module.exports = {
  QUEUE_PATH,
  LOCK_PATH,
  load,
  save,
  update,
  updateJob,
  stamp,
};

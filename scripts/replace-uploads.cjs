#!/usr/bin/env node
/**
 * Phase 3 of the reprocess workflow: publish the locally rebuilt videos and
 * retire the old versions they replace.
 *
 * For each job, in order:
 *   1. upload the rebuilt main video (--replace keeps the daily cap in force)
 *   2. rewrite the existing source-video comment in place with the new link
 *   3. only then delete the OLD main video (a failed comment update blocks this)
 *   4. upload the rebuilt teenage video
 *   5. add a fresh link-back comment on the NEW teenage video (the old one dies
 *      with the old video, so there is nothing to update there)
 *   6. delete the OLD teenage video
 *
 * Every delete uses the id stored in queue/jobs.json — there is no title-based
 * guessing. The uploader/deleter also verify channel ownership and title prefix.
 *
 * Usage:
 *   node scripts/replace-uploads.cjs all            # preview the plan
 *   node scripts/replace-uploads.cjs all --confirm  # do it
 *   node scripts/replace-uploads.cjs <id> [id...] --confirm
 *   node scripts/replace-uploads.cjs all --confirm --force  # ignore caps/marker
 *
 * Without --confirm it is a dry run. Daily caps (3 main + 3 teenage) still
 * apply, so replacing ~10 jobs takes several days. A job is marked
 * replacementDoneAt and skipped on later runs unless --force is given.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { remainingToday, DAILY_LIMITS } = require("./lib/upload-budget.cjs");
const { buildSourceComment } = require("./lib/source-comment.cjs");

const ROOT = path.join(__dirname, "..");
const QUEUE_PATH = path.join(ROOT, "queue", "jobs.json");
const UPLOAD_DIR = path.join(ROOT, "yt", "queue-uploads");
const COMMENT_DIR = path.join(ROOT, "yt", "queue-comments");
const UPLOADER = path.join(__dirname, "upload-queue-video.cjs");
const TEEN_COMMENTER = path.join(__dirname, "comment-teen-video.cjs");
const UPDATE_COMMENT = path.join(ROOT, "yt", "update-comment.cjs");
const DELETE_VIDEO = path.join(ROOT, "yt", "delete-video.cjs");
const NAAT_MODULES = "D:/Projects/naat-collection/node_modules";

const CONFIRM = process.argv.includes("--confirm");
const FORCE = process.argv.includes("--force");
const selector = process.argv[2];
if (!selector || selector.startsWith("--")) {
  console.error(
    "Usage: replace-uploads.cjs all|<id> [id...] [--confirm] [--force]\n" +
      "  no --confirm = dry run (nothing is uploaded, commented or deleted)",
  );
  process.exit(1);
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
  if (job) Object.assign(job, extra, { updatedAt: new Date().toISOString() });
  save(data);
}
function run(script, args, id) {
  const env = {
    ...process.env,
    NODE_PATH: [process.env.NODE_PATH, NAAT_MODULES].filter(Boolean).join(path.delimiter),
  };
  const res = spawnSync(process.execPath, [script, ...args], { stdio: "inherit", env, cwd: ROOT });
  if (res.error) throw new Error(`${id}: ${res.error.message}`);
  return res.status === null ? 1 : res.status;
}
function backup(file, suffix) {
  if (!file || !fs.existsSync(file)) return null;
  const copy = file.replace(/\.json$/, `${suffix}.json`);
  fs.copyFileSync(file, copy);
  return copy;
}
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
}
function fileExists(file) {
  return Boolean(file && fs.existsSync(file));
}

const data = load();
const jobs =
  selector === "all"
    ? data.jobs.filter(
        (j) =>
          // Only jobs rebuilt by --reprocess need replacing. New playlist jobs
          // have URLs and local videos too, but their uploads are already fresh.
          j.reprocessedAt &&
          !j.replacementDoneAt &&
          (j.youtubeUrl || j.teenYoutubeUrl) &&
          (j.videoOutput || j.teenVideoOutput),
      )
    : selector.split(",").map((id) => data.jobs.find((j) => j.id === id)).filter(Boolean);

if (!jobs.length) {
  console.log("No jobs need replacement.");
  process.exit(0);
}

console.log(`${CONFIRM ? "LIVE" : "DRY RUN"} — ${jobs.length} job(s) selected for upload replacement.`);
if (!CONFIRM) console.log("Add --confirm to upload, update comments and delete the old videos.\n");

let deferred = false;
let failed = 0;
for (const job of jobs) {
  const id = job.id;
  const fresh = load().jobs.find((j) => j.id === id) || job;
  if (fresh.replacementDoneAt && !FORCE) {
    console.log(`\n[${id}] already replaced at ${fresh.replacementDoneAt} — skipped`);
    continue;
  }

  // On a retry the live fields already point at the NEW videos. Always prefer
  // the stashed ids for deletion — deleting the current id would be catastrophic.
  const oldMainId = fresh.replacedMainVideoId || fresh.youtubeVideoId;
  const oldTeenId = fresh.replacedTeenVideoId || fresh.teenYoutubeVideoId;
  const oldMainUrl = fresh.replacedMainUrl || fresh.youtubeUrl;
  const oldTeenUrl = fresh.replacedTeenUrl || fresh.teenYoutubeUrl;
  const oldSourceCommentId = fresh.replacedSourceCommentId || fresh.sourceCommentId;
  const wantMain = !fresh.noExplanationSegments && fileExists(fresh.videoOutput);
  const wantTeen = fileExists(fresh.teenVideoOutput);
  const mainUploaded = Boolean(fresh.replacementMainUrl && fresh.replacementMainUrl === fresh.youtubeUrl);
  const teenUploaded = Boolean(fresh.replacementTeenUrl && fresh.replacementTeenUrl === fresh.teenYoutubeUrl);

  console.log(`\n[${id}] ${fresh.title || ""}`);
  console.log(`  old main : ${oldMainUrl || "(none)"}`);
  console.log(`  old teen : ${oldTeenId || "(none)"}`);
  console.log(`  new main : ${wantMain ? fresh.videoOutput : "(skip — no explanation / no file)"}`);
  console.log(`  new teen : ${wantTeen ? fresh.teenVideoOutput : "(skip — no file)"}`);

  if (!wantMain && !wantTeen) {
    console.log(`  SKIP — no rebuilt local videos`);
    continue;
  }
  if (!CONFIRM) {
    console.log("  planned: upload -> update source comment -> delete old main -> upload teen -> comment teen -> delete old teen");
    continue;
  }

  // Both channels need a slot before we start: the new teenage comment must be
  // able to link to the new main video, so never split a job across days.
  if (wantMain && !FORCE && remainingToday("main") <= 0) {
    console.log(`  DEFER — daily main upload cap reached (${DAILY_LIMITS.main}/day)`);
    deferred = true;
    continue;
  }
  if (wantTeen && !FORCE && remainingToday("teenage") <= 0) {
    console.log(`  DEFER — daily teenage upload cap reached (${DAILY_LIMITS.teenage}/day)`);
    deferred = true;
    continue;
  }

  try {
    // Keep the old ids/receipts for audit and so a crash can be recovered.
    const oldMainReceipt = path.join(UPLOAD_DIR, `${id}-result.json`);
    const oldTeenReceipt = path.join(UPLOAD_DIR, `${id}.teenage-result.json`);
    const oldSourceReceipt = fresh.sourceCommentReceipt || path.join(COMMENT_DIR, `${id}-result.json`);
    stamp(id, {
      replacedMainVideoId: oldMainId || undefined,
      replacedMainUrl: oldMainUrl || undefined,
      replacedTeenVideoId: oldTeenId || undefined,
      replacedTeenUrl: oldTeenUrl || undefined,
      replacedSourceCommentId: oldSourceCommentId || undefined,
      replacementError: undefined,
    });
    backup(oldMainReceipt, "-previous");
    backup(oldTeenReceipt, "-previous");
    backup(oldSourceReceipt, "-previous");

    let newMainUrl = fresh.youtubeUrl;
    let commentOk = true;
    let outstanding = false;

    if (wantMain && mainUploaded) {
      console.log(`  main already replaced — keeping ${newMainUrl}`);
    } else if (wantMain) {
      const code = run(UPLOADER, [id, "--channel", "main", "--replace"], id);
      if (code !== 0) throw new Error(`main upload exited ${code}`);
      const after = load().jobs.find((j) => j.id === id);
      newMainUrl = after.youtubeUrl;
      if (!newMainUrl || newMainUrl === oldMainUrl) throw new Error("main upload did not produce a new URL");
      stamp(id, { replacementMainUrl: newMainUrl });
      console.log(`  new main -> ${newMainUrl}`);
    }

    // Rewrite the existing source comment rather than posting another one.
    // This runs on retries too — a failed update is the one thing that keeps
    // the old main video alive, so it must be settled before deletion.
    if (wantMain && oldSourceCommentId) {
      const after = load().jobs.find((j) => j.id === id);
      const oldText = fresh.sourceCommentOriginalText || readJson(oldSourceReceipt)?.text;
      const text =
        oldText && oldMainUrl && oldText.includes(oldMainUrl)
          ? oldText.split(oldMainUrl).join(newMainUrl)
          : buildSourceComment(after, newMainUrl);
      const updateReceipt = path.join(COMMENT_DIR, `${id}-update-result.json`);
      const updateCode = run(
        UPDATE_COMMENT,
        [
          "--id", oldSourceCommentId,
          "--text", text,
          "--channel", "main",
          "--receipt", updateReceipt,
          "--confirm",
        ],
        id,
      );
      if (updateCode === 0) {
        stamp(id, {
          sourceCommentStatus: "commented",
          sourceCommentOriginalText: oldText || undefined,
          sourceCommentText: text,
          sourceCommentUpdatedAt: new Date().toISOString(),
          sourceCommentReceipt: updateReceipt,
          sourceCommentError: undefined,
          sourceCommentUpdateError: undefined,
        });
      } else {
        commentOk = false;
        outstanding = true;
        stamp(id, { sourceCommentUpdateError: `comment update exited ${updateCode}` });
      }
    } else if (wantMain) {
      console.log("  no existing source comment to update");
    }

    // Never delete the old main video while a live comment still links to it.
    if (oldMainId && wantMain && commentOk) {
      const code = run(
        DELETE_VIDEO,
        [
          "--id", oldMainId,
          "--channel", "main",
          "--expect-prefix", "[No Explanation]",
          "--receipt", path.join(UPLOAD_DIR, `${id}-old-main-delete.json`),
          "--confirm",
        ],
        id,
      );
      if (code === 0) {
        stamp(id, { oldMainDeletedAt: new Date().toISOString() });
        console.log(`  deleted old main ${oldMainId}`);
      } else if (code === 2) {
        console.log(`  old main ${oldMainId} was skipped (already gone or mismatch)`);
      } else {
        throw new Error(`old main deletion exited ${code}`);
      }
    } else if (oldMainId && !commentOk) {
      console.log(`  KEPT old main ${oldMainId} — source comment could not be updated`);
    }

    if (wantTeen && teenUploaded) {
      console.log(`  teen already replaced — keeping ${fresh.teenYoutubeUrl}`);
    } else if (wantTeen) {
      const code = run(UPLOADER, [id, "--channel", "teenage", "--replace"], id);
      if (code !== 0) throw new Error(`teenage upload exited ${code}`);
      const after = load().jobs.find((j) => j.id === id);
      if (!after.teenYoutubeUrl || after.teenYoutubeUrl === oldTeenUrl) {
        throw new Error("teenage upload did not produce a new URL");
      }
      stamp(id, { replacementTeenUrl: after.teenYoutubeUrl });
      console.log(`  new teen -> ${after.teenYoutubeUrl}`);

      // The old link-back comment lived on the old teenage video, which is
      // about to be deleted. Clear the old state and post a fresh one on the
      // new video, pointing at the new main URL (or skip if there is none).
      stamp(id, {
        teenCommentStatus: undefined,
        teenCommentId: undefined,
        teenCommentUrl: undefined,
        teenCommentedAt: undefined,
        teenCommentReceipt: undefined,
        teenCommentError: undefined,
        teenCommentSkipReason: undefined,
        teenCommentNote: undefined,
      });
      run(TEEN_COMMENTER, [id], id);

      if (oldTeenId) {
        const code = run(
          DELETE_VIDEO,
          [
            "--id", oldTeenId,
            "--channel", "teenage",
            "--expect-prefix", "[Teenage Voice]",
            "--receipt", path.join(UPLOAD_DIR, `${id}-old-teen-delete.json`),
            "--confirm",
          ],
          id,
        );
        if (code === 0) {
          stamp(id, { oldTeenDeletedAt: new Date().toISOString() });
          console.log(`  deleted old teen ${oldTeenId}`);
        } else if (code === 2) {
          console.log(`  old teen ${oldTeenId} was skipped (already gone or mismatch)`);
        } else {
          throw new Error(`old teen deletion exited ${code}`);
        }
      }
    }

    if (outstanding) {
      stamp(id, {
        replacementError: "old main video kept — source comment still links to it; re-run after fixing the comment",
      });
      console.log(`[${id}] replacement PARTIAL — old main kept, safe to re-run`);
    } else {
      stamp(id, { replacementDoneAt: new Date().toISOString(), replacementError: undefined });
      console.log(`[${id}] replacement complete`);
    }
  } catch (err) {
    failed++;
    console.error(`[${id}] replacement FAILED: ${err.message}`);
    stamp(id, { replacementError: err.message });
  }
}

if (deferred) console.log("\nSome jobs were deferred by the daily cap — re-run this command tomorrow.");
console.log("\nDone.");
// A nonzero exit lets the daily maintenance runner retry on its next trigger
// instead of considering today finished. Cap deferrals are not failures.
if (failed) process.exitCode = 1;

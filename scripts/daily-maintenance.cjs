#!/usr/bin/env node
/**
 * One unattended run per day, just after local midnight.
 *
 * Phase A — while reprocessed jobs still need publishing:
 *   run replace-uploads.cjs with the normal 1 main + 1 teenage cap.
 *
 * Phase B — once every replacement is done:
 *   lower the full-upload caps to 1/channel (queue/daily-limits.json) and run
 *   upload-shorts.cjs. Shorts now default to 5/channel/day with a 1-hour gap
 *   and prioritize the most recent Instagram posts. Lower NAAT_SHORTS_PER_DAY
 *   if your YouTube quota is still the default 10,000 units/day.
 *
 * The normal "Naat Research Queue" task keeps running every 30 min and reads
 * the same budget files, so it automatically respects the reduced caps.
 */
const fs = require("fs");
const path = require("path");
const https = require("https");
const { spawnSync } = require("child_process");
const youtubeAuto = require("./lib/youtube-auto.cjs");

const ROOT = path.join(__dirname, "..");
const QUEUE_PATH = path.join(ROOT, "queue", "jobs.json");
const LIMITS_PATH = path.join(ROOT, "queue", "daily-limits.json");
const LAST_RUN_PATH = path.join(ROOT, "queue", "maintenance-last-run.json");
const NAAT_MODULES = "D:/Projects/naat-collection/node_modules";

function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function load(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return fallback;
  }
}

/**
 * The task can fire while the PC is still bringing up its network (the first
 * run hit ENOTFOUND oauth2.googleapis.com and wasted a whole day). Wait for
 * DNS/TLS before starting any uploads.
 */
function waitForNetwork(attempts = 10, delayMs = 30000) {
  return new Promise((resolve) => {
    const check = (left) => {
      const req = https.get("https://oauth2.googleapis.com/token", { timeout: 10000 }, (res) => {
        res.resume();
        console.log(`Network ready (HTTP ${res.statusCode}).`);
        resolve(true);
      });
      req.on("error", (err) => {
        console.log(`Network check failed: ${err.message}${left > 1 ? ` — ${left - 1} tries left` : ""}`);
        if (left <= 1) return resolve(false);
        setTimeout(() => check(left - 1), delayMs);
      });
      req.on("timeout", () => req.destroy(new Error("timeout")));
    };
    check(attempts);
  });
}

const day = today();
const last = load(LAST_RUN_PATH, {});
// Only a SUCCESSFUL run closes the day. A failed run (network, YouTube error)
// leaves the day open so the next scheduled trigger can retry.
if (last.date === day && last.ok) {
  console.log(`Daily maintenance already ran successfully on ${day} — nothing to do.`);
  process.exit(0);
}

const jobs = load(QUEUE_PATH, { jobs: [] }).jobs || [];
const pending = jobs.filter(
  (j) =>
    j.reprocessedAt &&
    !j.replacementDoneAt &&
    (j.youtubeUrl || j.teenYoutubeUrl) &&
    (j.videoOutput || j.teenVideoOutput),
);

function markRun(code) {
  fs.mkdirSync(path.dirname(LAST_RUN_PATH), { recursive: true });
  fs.writeFileSync(
    LAST_RUN_PATH,
    JSON.stringify({ date: day, at: new Date().toISOString(), ok: code === 0, exitCode: code }, null, 2),
  );
}

function setLimits(main, teenage, reason) {
  fs.writeFileSync(
    LIMITS_PATH,
    JSON.stringify({ date: day, main, teenage, reason, at: new Date().toISOString() }, null, 2),
  );
  console.log(`Upload caps for ${day}: main ${main}, teenage ${teenage} (${reason})`);
}

function run(script, args) {
  const env = {
    ...process.env,
    NODE_PATH: [process.env.NODE_PATH, NAAT_MODULES].filter(Boolean).join(path.delimiter),
  };
  console.log(`\n=== ${path.basename(script)} ${args.join(" ")} ===`);
  const res = spawnSync(process.execPath, [path.join(ROOT, script), ...args], {
    stdio: "inherit",
    env,
    cwd: ROOT,
  });
  if (res.error) throw new Error(res.error.message);
  return res.status === null ? 1 : res.status;
}

(async () => {
  if (!youtubeAuto.autoUploadEnabled()) {
    console.log("Automatic YouTube uploads are switched off in the web controls — no scheduled uploads attempted.");
    process.exit(0);
  }

  if (!(await waitForNetwork())) {
    console.log("Network still unavailable — no uploads attempted; a later trigger will retry.");
    process.exit(1);
  }

  let code = 0;
  if (pending.length) {
    setLimits(1, 1, `replacement phase — ${pending.length} job(s) left`);
    console.log(`Publishing ${pending.length} reprocessed job(s): ${pending.map((j) => j.id).join(", ")}`);
    code = run("scripts/replace-uploads.cjs", ["all", "--confirm"]);
  } else {
    setLimits(1, 1, "shorts phase");
    code = run("scripts/upload-shorts.cjs", ["all", "--confirm"]);
  }

  markRun(code);
  console.log(`\nDaily maintenance finished (exit ${code}).`);
  process.exit(code);
})();

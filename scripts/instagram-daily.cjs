#!/usr/bin/env node
/**
 * One scheduled Instagram post per run.
 *
 * Called by run-instagram.cmd from the "Naat Instagram Upload" task. It picks
 * the next existing YouTube Short via reels.selectShorts() — custom Shorts
 * first, auto Shorts only as fallback — and runs the bot with an explicit
 * --key so a retry can never pick a different clip mid-run.
 *
 * A reached daily cap, an active minimum gap, or an empty queue is a successful
 * no-op (exit 0), so the four daily triggers do not show up as task failures.
 *
 * Transient connection failures are retried with backoff. Retries are skipped
 * when the selected key was already recorded or when the failure is ambiguous
 * (e.g. "Share did not complete") to avoid duplicate posts.
 */
const { spawnSync } = require("child_process");
const path = require("path");
const reels = require("./lib/reels.cjs");

const ROOT = path.join(__dirname, "..");
const BOT = path.join(__dirname, "instagram-reel-bot.cjs");
// Playwright is already installed in the naat-collection workspace; reuse it
// instead of duplicating a browser download in this project.
const NAAT_MODULES = "D:/Projects/naat-collection/node_modules";

// With 10-minute bot timeouts, 3 attempts + escalating 2/4-minute backoffs stay
// under the 45-min scheduled task limit (3*10 + 2 + 4 = 36 min + browser startup).
const RETRY_ATTEMPTS = Number(process.env.NAAT_INSTAGRAM_RETRY_ATTEMPTS || 3);
const RETRY_DELAY_MS = Number(process.env.NAAT_INSTAGRAM_RETRY_DELAY_MS || 2 * 60_000);

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isTransientNetworkError(text) {
  return /ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_ADDRESS_UNREACHABLE|ERR_SOCKET_NOT_CONNECTED|NS_ERROR_NET|net::|Navigation timeout|Timeout .* exceeded|page\.goto|internet|offline|Temporary failure in name resolution|getaddrinfo/i.test(
    text || "",
  );
}

function isAmbiguousPostError(text) {
  return /Share did not complete|after-share\.png|challenge not solved|already posted/i.test(text || "");
}

function wasPosted(key) {
  try {
    return reels.postedRecords().some((r) => r.key === key);
  } catch {
    return false;
  }
}

function runBot(key) {
  const env = {
    ...process.env,
    NODE_PATH: [process.env.NODE_PATH, NAAT_MODULES].filter(Boolean).join(path.delimiter),
  };
  const run = spawnSync(process.execPath, [BOT, "--upload", `--key=${key}`], {
    cwd: ROOT,
    env,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 20 * 1024 * 1024,
  });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  const output = `${run.stdout || ""}\n${run.stderr || ""}\n${run.error ? run.error.message : ""}`;
  return { status: run.status ?? 1, output };
}

const posting = reels.postingStatus();
if (!posting.ok) {
  log(`${posting.reason} — nothing to post`);
  process.exit(0);
}

const next = reels.selectShorts({ count: 1 })[0];
if (!next) {
  log("no available Short to post — nothing to do");
  process.exit(0);
}

log(`posting ${next.key} (${next.channel}, ${next.type})`);
for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
  if (wasPosted(next.key)) {
    log(`${next.key} is already recorded as posted — not retrying`);
    process.exit(0);
  }

  const run = runBot(next.key);
  if (run.status === 0) {
    log(`finished ${next.key}`);
    process.exit(0);
  }

  if (wasPosted(next.key)) {
    log(`${next.key} was recorded despite bot exit ${run.status} — treating as success`);
    process.exit(0);
  }

  const transient = isTransientNetworkError(run.output);
  const ambiguous = isAmbiguousPostError(run.output);
  log(`bot exited with code ${run.status} (attempt ${attempt}/${RETRY_ATTEMPTS}, transient=${transient}, ambiguous=${ambiguous})`);

  if (ambiguous) {
    log("ambiguous/unsafe failure — not auto-retrying to avoid duplicate post");
    process.exit(run.status || 1);
  }
  if (!transient || attempt === RETRY_ATTEMPTS) {
    process.exit(run.status || 1);
  }

  const delayMs = RETRY_DELAY_MS * attempt;
  log(`waiting ${Math.round(delayMs / 1000)}s before retry...`);
  sleep(delayMs);
}

process.exit(1);

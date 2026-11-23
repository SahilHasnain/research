#!/usr/bin/env node
/**
 * One scheduled Instagram post per run.
 *
 * Called by run-instagram.cmd from the "Naat Instagram Upload" task. It picks
 * the next existing YouTube Short via reels.selectShorts() — custom Shorts
 * first, auto Shorts only as fallback — and runs the bot with an explicit
 * --key so a retry can never pick a different clip mid-run.
 *
 * A reached daily cap or an empty queue is a successful no-op (exit 0), so the
 * four daily triggers do not show up as task failures.
 */
const { spawnSync } = require("child_process");
const path = require("path");
const reels = require("./lib/reels.cjs");

const ROOT = path.join(__dirname, "..");
const BOT = path.join(__dirname, "instagram-reel-bot.cjs");
// Playwright is already installed in the naat-collection workspace; reuse it
// instead of duplicating a browser download in this project.
const NAAT_MODULES = "D:/Projects/naat-collection/node_modules";

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

if (reels.remainingToday() <= 0) {
  log(`daily cap reached (${reels.dailyLimit()}/day) — nothing to post`);
  process.exit(0);
}

const next = reels.selectShorts({ count: 1 })[0];
if (!next) {
  log("no available Short to post — nothing to do");
  process.exit(0);
}

log(`posting ${next.key} (${next.channel}, ${next.type})`);
const env = {
  ...process.env,
  NODE_PATH: [process.env.NODE_PATH, NAAT_MODULES].filter(Boolean).join(path.delimiter),
};
const run = spawnSync(
  process.execPath,
  [BOT, "--upload", `--key=${next.key}`],
  { stdio: "inherit", env, cwd: ROOT },
);
if (run.status === 0) {
  log(`finished ${next.key}`);
  process.exit(0);
}
log(`bot exited with code ${run.status}`);
process.exit(run.status || 1);

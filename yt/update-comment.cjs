#!/usr/bin/env node
/**
 * Rewrite the text of an EXISTING comment (e.g. to point at a replacement
 * video) without posting a second comment.
 *
 * This is deliberately separate from comment-external.cjs: updating a comment
 * keeps its id, its thread and its history, so a reprocess never leaves a
 * duplicate link-dropping comment behind.
 *
 * Usage:
 *   node yt/update-comment.cjs --id <commentId> --text "<comment>" \
 *        --channel main|teenage [--receipt <file>] [--confirm]
 *
 * Without --confirm it is a dry run. Exit codes: 0 updated (or dry run), 1 error.
 */
const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");
const { google } = require("googleapis");

const ENV_PATH = "D:/Projects/naat-collection/.env.naat-collection";
const CHANNELS = { main: "GOOGLE_REFRESH_TOKEN", teenage: "GOOGLE_REFRESH_TOKEN_TEENAGE" };

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

dotenv.config({ path: ENV_PATH });

const commentId = arg("--id");
const text = arg("--text");
const key = arg("--channel", "main");
const receiptPath = arg("--receipt");
const CONFIRM = process.argv.includes("--confirm");

if (!commentId) throw new Error("Missing --id <commentId>");
if (!text) throw new Error("Missing --text \"<comment>\"");
const tokenName = CHANNELS[key];
if (!tokenName) throw new Error(`Unknown --channel "${key}" (use main|teenage)`);

function writeReceipt(result) {
  if (!receiptPath) return;
  fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
  fs.writeFileSync(
    receiptPath,
    JSON.stringify({ ...result, commentId, channel: key, text, at: new Date().toISOString() }, null, 2),
  );
}

(async () => {
  const auth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    "urn:ietf:wg:oauth:2.0:oob",
  );
  auth.setCredentials({ refresh_token: process.env[tokenName] });
  const youtube = google.youtube({ version: "v3", auth });

  const before = await youtube.comments.list({ part: ["snippet"], id: [commentId] });
  const old = before.data.items?.[0];
  if (!old) throw new Error(`Comment not found: ${commentId}`);
  const videoId = old.snippet?.videoId;
  console.log(`Comment : ${commentId}`);
  console.log(`Video   : ${videoId}`);
  console.log(`Old text: ${old.snippet?.textOriginal || ""}`);
  console.log(`New text: ${text}`);

  if (!CONFIRM) {
    console.log("DRY RUN — the comment was not changed.");
    writeReceipt({ status: "dry-run" });
    return;
  }

  await youtube.comments.update({
    part: ["snippet"],
    requestBody: { id: commentId, snippet: { textOriginal: text } },
  });
  const url = `https://www.youtube.com/watch?v=${videoId}&lc=${commentId}`;
  writeReceipt({ status: "updated", url });
  console.log(`Comment updated: ${url}`);
})().catch((e) => {
  console.error("\nERROR:", e.message);
  process.exit(1);
});

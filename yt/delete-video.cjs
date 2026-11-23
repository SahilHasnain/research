#!/usr/bin/env node
/**
 * Delete an OLD uploaded video after its replacement is live.
 *
 * Safety checks before deleting:
 *   - the video must still exist and belong to the authenticated channel
 *   - its title must start with the expected channel prefix
 *   - the caller passes the id explicitly — there is no title/heuristic lookup
 *
 * Usage:
 *   node yt/delete-video.cjs --id <videoId> --channel main|teenage \
 *        --expect-prefix "[No Explanation]" [--receipt <file>] [--confirm]
 *
 * Exit codes: 0 deleted (or dry run), 2 skipped, 1 error.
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

const videoId = arg("--id");
const key = arg("--channel", "main");
const expectPrefix = arg("--expect-prefix");
const receiptPath = arg("--receipt");
const CONFIRM = process.argv.includes("--confirm");

if (!videoId) throw new Error("Missing --id <videoId>");
const tokenName = CHANNELS[key];
if (!tokenName) throw new Error(`Unknown --channel "${key}" (use main|teenage)`);

function done(result, code) {
  if (receiptPath) {
    fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
    fs.writeFileSync(
      receiptPath,
      JSON.stringify({ ...result, videoId, channel: key, at: new Date().toISOString() }, null, 2),
    );
  }
  if (result.reason) console.log(`Skipped: ${result.reason}`);
  process.exit(code);
}

(async () => {
  const auth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    "urn:ietf:wg:oauth:2.0:oob",
  );
  auth.setCredentials({ refresh_token: process.env[tokenName] });
  const youtube = google.youtube({ version: "v3", auth });

  const mine = await youtube.channels.list({ part: ["id"], mine: true });
  const channelId = mine.data.items?.[0]?.id;
  if (!channelId) throw new Error("Could not read the authenticated channel");

  const res = await youtube.videos.list({ part: ["snippet"], id: [videoId] });
  const video = res.data.items?.[0];
  if (!video) done({ status: "skipped", reason: `videoNotFound: ${videoId} (already deleted?)` }, 2);
  if (video.snippet.channelId !== channelId) done({ status: "skipped", reason: "notOwned — wrong channel" }, 2);
  if (expectPrefix && !String(video.snippet.title || "").startsWith(expectPrefix)) {
    done({ status: "skipped", reason: `titleMismatch — expected "${expectPrefix}...", got "${video.snippet.title}"` }, 2);
  }

  console.log(`Deleting: ${video.snippet.title} (${videoId}) from ${key}`);
  if (!CONFIRM) {
    console.log("DRY RUN — the video was not deleted.");
    done({ status: "dry-run" }, 0);
  }

  await youtube.videos.delete({ id: videoId });
  console.log(`Deleted: https://youtu.be/${videoId}`);
  done({ status: "deleted", title: video.snippet.title }, 0);
})().catch((e) => {
  console.error("\nERROR:", e.message);
  process.exit(1);
});

#!/usr/bin/env node
/** Manually update only a queue video's YouTube title, preserving its other snippet metadata. */
const path = require("path");
const dotenv = require("dotenv");
const { google } = require("googleapis");
const queueStore = require("../scripts/lib/queue-store.cjs");
const { buildFullTitle } = require("../scripts/lib/title-variants.cjs");

const ROOT = path.join(__dirname, "..");
const ENV_PATH = "D:/Projects/naat-collection/.env.naat-collection";
dotenv.config({ path: ENV_PATH });

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

const id = arg("--id");
const confirm = process.argv.includes("--confirm");
if (!id) throw new Error("Usage: node yt/update-video-title.cjs --id <queue-job-id> [--confirm]");

async function main() {
  const job = queueStore.load().jobs.find((entry) => entry.id === id);
  if (!job?.youtubeUrl) throw new Error(`Queue job ${id} has no main-channel YouTube URL`);
  const videoId = job.youtubeVideoId || String(job.youtubeUrl).match(/(?:youtu\.be\/|v=)([\w-]{11})/)?.[1];
  if (!videoId) throw new Error(`Could not extract YouTube video id from ${job.youtubeUrl}`);

  const title = buildFullTitle("main", "[No Explanation]", job.title || id, job.id);
  const auth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    "urn:ietf:wg:oauth:2.0:oob",
  );
  if (!process.env.GOOGLE_REFRESH_TOKEN) throw new Error("Missing GOOGLE_REFRESH_TOKEN");
  auth.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth });

  const [channelResponse, videoResponse] = await Promise.all([
    youtube.channels.list({ part: ["snippet"], mine: true }),
    youtube.videos.list({ part: ["snippet"], id: [videoId] }),
  ]);
  const channel = channelResponse.data.items?.[0];
  const video = videoResponse.data.items?.[0];
  if (!channel) throw new Error("No channel returned for GOOGLE_REFRESH_TOKEN");
  if (!video) throw new Error(`YouTube video ${videoId} was not found or is not accessible`);
  if (video.snippet.channelId !== channel.id) {
    throw new Error(`Video ${videoId} belongs to a different channel; refusing to edit it`);
  }

  console.log(`Video : ${job.youtubeUrl}`);
  console.log(`Channel: ${channel.snippet.title}`);
  console.log(`Old title: ${video.snippet.title}`);
  console.log(`New title: ${title} (${title.length}/100)`);
  if (!confirm) {
    console.log("DRY RUN — no YouTube metadata changed. Re-run with --confirm to update the title.");
    return;
  }

  const snippet = {
    title,
    description: video.snippet.description || "",
    categoryId: video.snippet.categoryId,
  };
  for (const field of ["tags", "defaultLanguage", "defaultAudioLanguage"]) {
    if (video.snippet[field] !== undefined) snippet[field] = video.snippet[field];
  }
  const updated = await youtube.videos.update({
    part: ["snippet"],
    requestBody: { id: videoId, snippet },
  });
  console.log(`Updated title: ${updated.data.snippet.title}`);
}

main().catch((error) => {
  console.error("ERROR:", error.message);
  process.exit(1);
});

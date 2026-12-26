#!/usr/bin/env node
/** Set the existing local thumbnail on an already-uploaded main-channel video. */
const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");
const { google } = require("googleapis");
const queueStore = require("../scripts/lib/queue-store.cjs");

const ROOT = path.join(__dirname, "..");
const ENV_PATH = "D:/Projects/naat-collection/.env.naat-collection";
dotenv.config({ path: ENV_PATH });

const jobId = process.argv[2];
if (!jobId || !process.argv.includes("--confirm")) {
  console.error("Usage: node yt/set-video-thumbnail.cjs <queue-job-id> --confirm");
  process.exit(1);
}

async function main() {
  const job = queueStore.load().jobs.find((entry) => entry.id === jobId);
  if (!job?.youtubeUrl) throw new Error(`Queue job ${jobId} has no main-channel YouTube URL`);
  const videoId = job.youtubeVideoId || String(job.youtubeUrl).match(/(?:youtu\.be\/|v=)([\w-]{11})/)?.[1];
  if (!videoId) throw new Error(`Could not extract video id from ${job.youtubeUrl}`);
  const thumbnailPath = job.thumbPath || path.join(ROOT, "download", `${jobId}-thumb.jpg`);
  if (!fs.existsSync(thumbnailPath)) throw new Error(`Thumbnail file not found: ${thumbnailPath}`);
  const bytes = fs.statSync(thumbnailPath).size;
  if (bytes <= 5000 || bytes > 2 * 1024 * 1024) {
    throw new Error(`Thumbnail must be between 5 KB and 2 MB; found ${bytes} bytes`);
  }
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET || !process.env.GOOGLE_REFRESH_TOKEN) {
    throw new Error("Missing main-channel Google OAuth credentials");
  }

  const auth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    "urn:ietf:wg:oauth:2.0:oob",
  );
  auth.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth });
  const [channelResponse, videoResponse] = await Promise.all([
    youtube.channels.list({ part: ["snippet"], mine: true }),
    youtube.videos.list({ part: ["snippet"], id: [videoId] }),
  ]);
  const channel = channelResponse.data.items?.[0];
  const video = videoResponse.data.items?.[0];
  if (!channel) throw new Error("No channel returned for GOOGLE_REFRESH_TOKEN");
  if (!video) throw new Error(`Video ${videoId} was not found or is not accessible`);
  if (video.snippet.channelId !== channel.id) {
    throw new Error(`Video ${videoId} belongs to a different channel; refusing to set its thumbnail`);
  }

  console.log(`Video: ${job.youtubeUrl}`);
  console.log(`Channel: ${channel.snippet.title}`);
  console.log(`Thumbnail: ${thumbnailPath} (${(bytes / 1024).toFixed(1)} KB)`);
  const result = await youtube.thumbnails.set({
    videoId,
    media: { mimeType: "image/jpeg", body: fs.createReadStream(thumbnailPath) },
  });

  const finalJob = queueStore.updateJob(jobId, (saved) => {
    saved.thumbnailSet = true;
    saved.updatedAt = new Date().toISOString();
    return true;
  });
  if (!finalJob) throw new Error(`Video thumbnail set succeeded, but queue job ${jobId} disappeared`);

  if (job.uploadReceipt && fs.existsSync(job.uploadReceipt)) {
    try {
      const receipt = JSON.parse(fs.readFileSync(job.uploadReceipt, "utf8"));
      receipt.thumbnail = thumbnailPath;
      fs.writeFileSync(job.uploadReceipt, JSON.stringify(receipt, null, 2));
    } catch (err) {
      console.warn(`Thumbnail was set, but receipt update failed: ${err.message}`);
    }
  }
  console.log(`Thumbnail set successfully for ${videoId}.`);
  if (result.data?.items?.length) console.log(`YouTube returned ${result.data.items.length} thumbnail option(s).`);
}

main().catch((error) => {
  console.error("ERROR:", error.message);
  process.exit(1);
});

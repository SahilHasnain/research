#!/usr/bin/env node
/** Sequential explicit upload of both video variants to the Teenage Voice channel. */
const { spawnSync } = require("child_process");
const queueStore = require("./lib/queue-store.cjs");

const ROOT = require("path").join(__dirname, "..");
const UPLOADER = require("path").join(__dirname, "upload-queue-video.cjs");
const id = process.argv[2];
if (!id) throw new Error("Usage: force-upload-both.cjs <queue-job-id>");

const job = queueStore.load().jobs.find((entry) => entry.id === id);
if (!job) throw new Error(`No queue job with id ${id}`);

const variants = [
  ["main", "teenNoExplanationYoutubeUrl"],
  ["teenage", "teenYoutubeUrl"],
];
let attempted = 0;
for (const [variant, urlField] of variants) {
  const fresh = queueStore.load().jobs.find((entry) => entry.id === id);
  if (fresh?.[urlField]) {
    console.log(`[${id}] ${variant} version already exists on the Teenage Voice channel — skipping`);
    continue;
  }
  attempted += 1;
  console.log(`[${id}] uploading ${variant} version to Teenage Voice channel`);
  const result = spawnSync(
    process.execPath,
    [UPLOADER, id, "--channel", "teenage", "--variant", variant, "--confirm", "--force"],
    { stdio: "inherit", cwd: ROOT, env: process.env },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}
if (!attempted) console.log(`[${id}] both variants are already uploaded to the Teenage Voice channel`);

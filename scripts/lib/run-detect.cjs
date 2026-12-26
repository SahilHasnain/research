#!/usr/bin/env node
const { detect } = require("./detect.cjs");

const [id, audioPath, detPath, durationStr] = process.argv.slice(2);
if (!id || !audioPath || !detPath) {
  console.error("Usage: run-detect.cjs <id> <audioPath> <detPath> <duration>");
  process.exit(2);
}

try {
  detect(id, audioPath, detPath, Number(durationStr || 0), {
    aiUrl: process.env.NAAT_AI_URL,
    attempts: process.env.NAAT_DETECT_ATTEMPTS,
  });
  process.exit(0);
} catch (err) {
  console.error(`[${id}] detect failed: ${err.message}`);
  process.exit(1);
}

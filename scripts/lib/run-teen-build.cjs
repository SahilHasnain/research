#!/usr/bin/env node
const { ensureTeenVideo } = require("./teen-local.cjs");

const id = process.argv[2];
if (!id) {
  console.error("Usage: run-teen-build.cjs <job-id>");
  process.exit(2);
}

try {
  ensureTeenVideo(id);
  process.exit(0);
} catch (err) {
  console.error(`[${id}] teen build failed: ${err.message}`);
  process.exit(1);
}

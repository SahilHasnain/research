#!/usr/bin/env node
/**
 * Background worker for one custom Short build. Receives a prepared plan as a
 * JSON argument so the HTTP server never blocks on ffmpeg.
 */
const { buildCustomShortFile } = require("./custom-short-local.cjs");

try {
  const plan = JSON.parse(process.argv[2]);
  buildCustomShortFile(plan);
  process.stdout.write("ok");
} catch (err) {
  process.stderr.write(String(err && err.message ? err.message : err));
  process.exitCode = 1;
}

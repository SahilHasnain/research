const fs = require("fs");
const { execFileSync } = require("child_process");

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function waitForHealth(healthUrl, timeoutMs = 10 * 60 * 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const out = execFileSync(
        "curl",
        ["-sS", "-m", "15", "-o", "-", "-w", "\n%{http_code}", healthUrl],
        { encoding: "utf-8" },
      ).trim();
      if (out.endsWith("200")) return true;
    } catch {
      // service not up yet
    }
    if (Date.now() > deadline) return false;
    console.log(`  waiting for AI service at ${healthUrl} ...`);
    sleep(15000);
  }
}

function detectOnce(id, audioPath, detPath, aiUrl) {
  if (fs.existsSync(detPath)) fs.unlinkSync(detPath);
  let httpCode = "";
  try {
    httpCode = execFileSync(
      "curl",
      ["-sS", "--max-time", "0", "-F", `audio=@${audioPath};type=audio/mpeg`, "-o", detPath, "-w", "%{http_code}", aiUrl],
      { encoding: "utf-8" },
    ).trim();
  } catch (err) {
    throw new Error(`detection request failed (${String(err.message).split("\n")[0].trim()})`);
  }
  if (httpCode !== "200") {
    let body = "";
    try { body = fs.readFileSync(detPath, "utf-8").slice(0, 300); } catch {}
    throw new Error(`AI service HTTP ${httpCode}: ${body}`);
  }
  try {
    return JSON.parse(fs.readFileSync(detPath, "utf-8"));
  } catch {
    throw new Error("AI service returned a truncated/invalid JSON body");
  }
}

function detect(id, audioPath, detPath, duration, options = {}) {
  const aiUrl = options.aiUrl || process.env.NAAT_AI_URL || "http://localhost:8000/detect-segments";
  const healthUrl = options.healthUrl || aiUrl.replace(/\/detect-segments.*$/, "/health");
  const attempts = Number(options.attempts || process.env.NAAT_DETECT_ATTEMPTS || 5);

  console.log(`[${id}] detecting explanation (${Number(duration || 0).toFixed(0)}s audio)...`);
  if (!waitForHealth(healthUrl)) console.error(`[${id}] AI service not healthy yet — trying anyway`);

  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const detection = detectOnce(id, audioPath, detPath, aiUrl);
      console.log(
        `[${id}] explanation: ${detection.speechSegments?.length || 0} segment(s), ` +
          `${Number(detection.totalSpeechDuration || 0).toFixed(1)}s`,
      );
      return detection;
    } catch (err) {
      lastErr = err;
      console.error(`[${id}] detection attempt ${attempt}/${attempts} failed: ${err.message}`);
      if (attempt === attempts) break;
      sleep(10000);
      if (!waitForHealth(healthUrl)) break;
    }
  }
  throw lastErr;
}

module.exports = { detect, waitForHealth };

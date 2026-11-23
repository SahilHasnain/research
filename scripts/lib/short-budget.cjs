/**
 * Separate, deliberately small budget for Short uploads.
 *
 * A normal upload costs 1600 YouTube quota units and the main + teenage caps
 * already allow 6/day (~9600 of the default 10000). Shorts therefore have their
 * own opt-in cap of 1 per channel per day by default (NAAT_SHORTS_PER_DAY), so
 * running upload-shorts.cjs never blows through the daily quota by accident.
 *
 *   queue/short-uploads.json
 *   { "days": { "2026-11-19": { "main": ["<id>:start"], "teenage": [] } } }
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const BUDGET_PATH = path.join(ROOT, "queue", "short-uploads.json");
const PER_DAY = Number(process.env.NAAT_SHORTS_PER_DAY || 1);

function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function read() {
  try {
    const raw = JSON.parse(fs.readFileSync(BUDGET_PATH, "utf-8"));
    if (raw && typeof raw.days === "object" && raw.days !== null) return { days: raw.days };
  } catch {}
  return { days: {} };
}

function uploadedToday(channel) {
  const day = read().days[today()];
  return day && typeof day === "object" ? day[channel] || [] : [];
}

function remainingToday(channel) {
  return Math.max(0, PER_DAY - uploadedToday(channel).length);
}

function recordUpload(id, key, channel) {
  const data = read();
  const day = today();
  const entry = data.days[day] && typeof data.days[day] === "object" ? { ...data.days[day] } : {};
  const mark = `${id}:${key}`;
  const ids = entry[channel] || [];
  if (!ids.includes(mark)) ids.push(mark);
  entry[channel] = ids;
  data.days[day] = entry;

  const keep = Object.keys(data.days).sort().slice(-30);
  const days = {};
  for (const d of keep) days[d] = data.days[d];
  fs.mkdirSync(path.dirname(BUDGET_PATH), { recursive: true });
  fs.writeFileSync(BUDGET_PATH, JSON.stringify({ days }, null, 2));
  return { count: ids.length, limit: PER_DAY, remaining: remainingToday(channel) };
}

module.exports = { remainingToday, uploadedToday, recordUpload, DAILY_LIMIT: PER_DAY };

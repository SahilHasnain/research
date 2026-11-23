/**
 * Playlist -> queue ingestion.
 *
 * A playlist id is stored in queue/playlist.json. Every processor run calls
 * syncPlaylist() first, so videos added to the playlist are picked up by the
 * next scheduled (30-minute) run. Existing jobs are never duplicated: the
 * video id is the identity, exactly like queue.cjs add.
 *
 * Enumeration uses yt-dlp's flat playlist mode — no YouTube API quota is used,
 * and private/deleted entries are skipped. Playlist order is preserved.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..", "..");
const CONFIG_PATH = path.join(ROOT, "queue", "playlist.json");
const QUEUE_PATH = path.join(ROOT, "queue", "jobs.json");

function parsePlaylistId(input) {
  const s = String(input || "").trim();
  if (!s) return null;
  const fromUrl = /[?&]list=([A-Za-z0-9_-]{10,})/.exec(s);
  if (fromUrl) return fromUrl[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(s) ? s : null;
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
  } catch {
    return {};
  }
}

/** Store (or clear) the playlist that feeds the queue. */
function setPlaylist(input) {
  if (input === "off" || input === "clear" || input === "none") {
    try {
      fs.unlinkSync(CONFIG_PATH);
    } catch {}
    return null;
  }
  const id = parsePlaylistId(input);
  if (!id) throw new Error(`Cannot parse a playlist id from: ${input}`);
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ playlistId: id, updatedAt: new Date().toISOString() }, null, 2));
  return id;
}

function currentPlaylist() {
  return readConfig().playlistId || null;
}

function playlistUrl(id) {
  return `https://www.youtube.com/playlist?list=${id}`;
}

/** Enumerate the playlist without downloading anything (yt-dlp, 0 API quota). */
function listEntries(id) {
  const out = execFileSync(
    "yt-dlp",
    ["--flat-playlist", "--dump-json", "--no-warnings", "--skip-download", playlistUrl(id)],
    { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024 },
  );
  const entries = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && entry.id) entries.push(entry);
    } catch {
      // ignore warnings / non-JSON lines
    }
  }
  return entries;
}

/**
 * Add every downloadable playlist entry that is not already in the queue.
 * Returns { enabled, playlistId, total, added, skipped }.
 */
function syncPlaylist() {
  const playlistId = currentPlaylist();
  if (!playlistId) return { enabled: false, added: [], skipped: 0, total: 0 };

  const entries = listEntries(playlistId);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(QUEUE_PATH, "utf-8"));
  } catch {
    data = { jobs: [] };
  }
  const known = new Set(data.jobs.map((j) => j.id));
  const added = [];
  let skipped = 0;

  entries.forEach((entry, index) => {
    const id = String(entry.id || "");
    if (!/^[\w-]{11}$/.test(id)) {
      skipped++;
      return;
    }
    if (entry.availability && !["public", "unlisted"].includes(entry.availability)) {
      skipped++;
      return;
    }
    if (known.has(id)) return;

    known.add(id);
    added.push(id);
    data.jobs.push({
      id,
      url: `https://www.youtube.com/watch?v=${id}`,
      title: String(entry.title || "").slice(0, 200) || undefined,
      status: "pending",
      addedAt: new Date().toISOString(),
      source: "playlist",
      playlistId,
      playlistPosition: index + 1,
    });
  });

  if (added.length) fs.writeFileSync(QUEUE_PATH, JSON.stringify(data, null, 2));
  return { enabled: true, playlistId, total: entries.length, added, skipped };
}

module.exports = { setPlaylist, currentPlaylist, syncPlaylist, parsePlaylistId, playlistUrl };

/**
 * Stable-but-varied YouTube title formats.
 *
 * Avoids posting every video with the exact same template while keeping titles
 * deterministic per job/key (so retries/dry-runs stay stable). The channel
 * prefix is always kept at the start.
 */
function hash(text) {
  let h = 0;
  for (const ch of String(text || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

function cleanTrack(title) {
  return String(title || "")
    .replace(/\s+/g, " ")
    .trim();
}

const FULL_FORMATS = {
  main: [
    (prefix, track) => `${prefix} ${track}`,
    (prefix, track) => `${prefix} ${track} | Pure Naat`,
    (prefix, track) => `${prefix} ${track} - Full Naat`,
    (prefix, track) => `${prefix} ${track} (Pure Naat Audio)`,
  ],
  teenage: [
    (prefix, track) => `${prefix} ${track}`,
    (prefix, track) => `${prefix} ${track} | Teen Version`,
    (prefix, track) => `${prefix} ${track} - Teen Naat`,
    (prefix, track) => `${prefix} ${track} (Teen Voice Version)`,
  ],
};

const SHORT_FORMATS = {
  main: [
    (prefix, track, label) => `${prefix} ${track} | Short ${label}`,
    (prefix, track, label) => `${prefix} ${track} (${label} Clip)`,
    (prefix, track, label) => `${prefix} ${track} - Short Clip ${label}`,
  ],
  teenage: [
    (prefix, track, label) => `${prefix} ${track} | Short ${label}`,
    (prefix, track, label) => `${prefix} ${track} (${label} Clip)`,
    (prefix, track, label) => `${prefix} ${track} - Short Clip ${label}`,
  ],
};

function pick(formats, seed) {
  return formats[hash(seed) % formats.length];
}

/** Keep meaningful trailing years intact when the YouTube 100-char limit hits. */
function fitTrack(prefix, track, render) {
  const baseLength = render(prefix, "").length;
  const available = Math.max(0, 100 - baseLength);
  if (track.length <= available) return track;

  // Preserve a trailing year and its separator rather than emitting "202".
  const yearMatch = /^(.*?)(?:\s+-\s+)((?:19|20)\d{2})$/.exec(track);
  if (yearMatch) {
    const yearSuffix = `—${yearMatch[2]}`;
    const bodyBudget = Math.max(0, available - yearSuffix.length - 1);
    const sourceBody = yearMatch[1];
    let body = sourceBody.slice(0, bodyBudget).trimEnd();
    if (sourceBody.length > bodyBudget) {
      const wordBoundary = body.lastIndexOf(" ");
      if (wordBoundary > Math.floor(bodyBudget * 0.55)) body = body.slice(0, wordBoundary);
      return `${body}…${yearSuffix}`;
    }
    return `${body}${yearSuffix}`;
  }

  let body = track.slice(0, Math.max(0, available - 1)).trimEnd();
  if (track.length > available - 1) {
    const wordBoundary = body.lastIndexOf(" ");
    if (wordBoundary > Math.floor(available * 0.55)) body = body.slice(0, wordBoundary);
  }
  return `${body}…`;
}

function buildFullTitle(channel, prefix, track, seed) {
  const formats = FULL_FORMATS[channel] || FULL_FORMATS.main;
  const clean = cleanTrack(track);
  let format = pick(formats, seed || `${channel}:${clean}`);
  // For long titles, prefer the plain variant over dropping several words
  // just to fit a small decorative suffix.
  if (format(prefix, clean).length > 100 && formats[0](prefix, clean).length < format(prefix, clean).length) {
    format = formats[0];
  }
  const fitted = fitTrack(prefix, clean, format);
  return format(prefix, fitted).slice(0, 100);
}

function buildShortTitle(channel, prefix, track, label, seed) {
  const formats = SHORT_FORMATS[channel] || SHORT_FORMATS.main;
  const clean = cleanTrack(track);
  const format = (p, t) => pick(formats, seed || `${channel}:${clean}:${label}`)(p, t, label);
  const fitted = fitTrack(prefix, clean, format);
  return format(prefix, fitted).slice(0, 100);
}

module.exports = { buildFullTitle, buildShortTitle };

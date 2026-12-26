/**
 * Shared normaliser for the web-editable custom Short rank.
 *
 * Rank 1 is highest. Missing/invalid values mean "unranked"; older records with
 * priorityShort: true are treated as rank 1 so old data keeps working.
 */
function normalizeShortRank(value, legacyPriority = false) {
  const number = Number(value);
  if (Number.isInteger(number) && number > 0) return number;
  return legacyPriority ? 1 : null;
}

module.exports = { normalizeShortRank };

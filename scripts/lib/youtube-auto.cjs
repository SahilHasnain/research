/** Persistent local switch for unattended YouTube publishing. */
const fs = require("fs");
const path = require("path");

const SETTINGS_FILE = path.join(__dirname, "..", "..", "queue", "youtube-auto-settings.json");

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    return {
      enabled: raw.enabled === true,
      updatedAt: raw.updatedAt || null,
    };
  } catch {
    // Safe default: automatic YouTube uploads stay off until explicitly enabled.
    return { enabled: false, updatedAt: null };
  }
}

function autoUploadEnabled() {
  return loadSettings().enabled;
}

function saveSettings(enabled) {
  if (typeof enabled !== "boolean") throw new Error("enabled must be a boolean");
  const settings = { enabled, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  return settings;
}

module.exports = { SETTINGS_FILE, loadSettings, autoUploadEnabled, saveSettings };

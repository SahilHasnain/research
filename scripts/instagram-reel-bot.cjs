#!/usr/bin/env node
/**
 * Instagram bot for the Shorts that already exist for YouTube.
 *
 * DEFAULT = DRY RUN. It lists the next existing Shorts (custom ones first,
 * then auto first/last-minute ones) and prints their captions. It never opens a
 * browser, never encodes anything and never posts.
 *
 * Both main and teenage Shorts go to ONE Instagram account, configured in:
 *   D:/Projects/naat-collection/.env.naat-collection
 *     INSTAGRAM_USERNAME / INSTAGRAM_PASSWORD / PLAY_STORE_URL /
 *     TITLE_PREFIX / APP_NAME
 *
 * Posting requires the explicit --upload flag. It uses a persistent Playwright
 * profile and a 4/day cap (NAAT_REELS_PER_DAY overrides it).
 *
 * Usage:
 *   npm run reels                                  # next 2 Shorts (dry run)
 *   npm run reels -- --job=tsOgTlK9ZH8              # one naat
 *   npm run reels -- --channel=teenage --count=3    # only teenage
 *   npm run reels:list                             # posted history + next up
 *   npm run reels:upload                           # EXPLICIT opt-in: next Short
 *   npm run reels:upload -- --job=...               # a Short from one naat
 *   npm run reels:upload -- --key=<short key>       # an exact Short
 */
const fs = require("fs");
const path = require("path");
const reels = require("./lib/reels.cjs");

const PROFILE_DIR = path.join(__dirname, "instagram-profile");
const DEBUG_DIR = path.join(__dirname, "instagram-debug");

function parseArgs(argv) {
  const flags = { count: 2 };
  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!match) throw new Error(`Unknown argument: ${arg}`);
    const key = match[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    flags[key] = match[2] === undefined ? true : match[2];
  }
  return flags;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rand(a, b) {
  return Math.floor(Math.random() * (b - a + 1)) + a;
}

async function screenshot(page, name) {
  fs.mkdirSync(DEBUG_DIR, { recursive: true });
  await page.screenshot({ path: path.join(DEBUG_DIR, name) });
}

/** Instagram ignores some synthetic clicks; use a real mouse down/up as well. */
async function humanClick(page, locator, { jitter = 4, holdMs = 120 } = {}) {
  const box = await locator.boundingBox().catch(() => null);
  if (box) {
    const cx = box.x + box.width / 2 + (Math.random() * jitter * 2 - jitter);
    const cy = box.y + box.height / 2 + (Math.random() * jitter * 2 - jitter);
    await page.mouse.move(cx, cy, { steps: 6 + Math.floor(Math.random() * 4) });
    await sleep(rand(150, 400));
    await page.mouse.down();
    await sleep(rand(holdMs, holdMs + 150));
    await page.mouse.up();
  }
  try {
    await locator.click({ timeout: 4000 });
  } catch {
    /* the real mouse sequence above may already have done it */
  }
}

async function handleChallenge(page) {
  const challenge = page.getByText(/challenge|suspicious|confirm it's you|verify/i).first();
  if (!(await challenge.isVisible({ timeout: 4000 }).catch(() => false))) return false;
  console.log("  security challenge detected — solve it in the browser (up to 3 min)");
  await screenshot(page, "challenge.png");
  for (let i = 0; i < 36; i += 1) {
    await sleep(5000);
    if (!(await challenge.isVisible({ timeout: 2000 }).catch(() => false))) {
      console.log("  challenge cleared");
      await sleep(rand(2000, 3000));
      return true;
    }
  }
  throw new Error("Challenge not solved within 3 minutes");
}

async function ensureLogin(page) {
  await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded" });
  await sleep(rand(3000, 5000));

  // Fresh profile: fill the saved credentials from naat-collection's env file.
  const username = page
    .locator('input[name="username"], input[aria-label="Phone number, username, or email"]')
    .first();
  if (await username.isVisible({ timeout: 3000 }).catch(() => false)) {
    const user = process.env.INSTAGRAM_USERNAME;
    const pass = process.env.INSTAGRAM_PASSWORD;
    if (!user || !pass) {
      throw new Error(
        `INSTAGRAM_USERNAME / INSTAGRAM_PASSWORD missing — check ${reels.ENV_FILE}`,
      );
    }
    await username.fill(user);
    await page.locator('input[name="password"]').first().fill(pass);
    await page.locator('button[type="submit"]').first().click();
    await sleep(rand(4000, 6000));
  } else {
    // Saved profile: confirm "Continue as ...", then password if asked again.
    const cont = page.locator('[role="button"][aria-label^="Continue "]').first();
    if (await cont.isVisible({ timeout: 3000 }).catch(() => false)) {
      console.log("  continuing as saved profile...");
      await humanClick(page, cont);
      await sleep(rand(3000, 5000));
      const pwd = page.locator('input[name="password"]');
      if (await pwd.isVisible({ timeout: 3000 }).catch(() => false)) {
        const secret = process.env.INSTAGRAM_PASSWORD;
        if (!secret) throw new Error(`INSTAGRAM_PASSWORD missing — check ${reels.ENV_FILE}`);
        await pwd.fill(secret);
        await page.locator("button[type=submit]").first().click();
        await sleep(rand(4000, 6000));
      }
    }
  }
  await handleChallenge(page);
}

async function openCreateMenu(page) {
  const create = page
    .locator('a:has(svg[aria-label="New post"]), svg[aria-label="New post"]')
    .first();
  await create.waitFor({ state: "visible", timeout: 30000 });
  const box = await create.boundingBox();
  await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 5, { steps: 8 });
  await sleep(rand(200, 400));
  await page.mouse.down();
  await sleep(rand(150, 300));
  await page.mouse.up();
  await sleep(rand(2000, 3000));
  await handleChallenge(page);

  const open = await page
    .getByText("Create new post", { exact: true })
    .isVisible({ timeout: 3000 })
    .catch(() => false);
  if (!open) {
    await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 5, { steps: 6 });
    await sleep(rand(200, 400));
    await page.mouse.down();
    await sleep(rand(150, 300));
    await page.mouse.up();
    await sleep(rand(2000, 3000));
  }
}

async function uploadShort(page, videoPath, caption) {
  await openCreateMenu(page);
  const input = page.locator("input[type=file]").first();
  await input.waitFor({ state: "attached", timeout: 20000 }).catch(async () => {
    await screenshot(page, "create-menu.png");
    throw new Error("Create menu did not open — see instagram-debug/create-menu.png");
  });
  await input.setInputFiles(videoPath);

  const next = page.getByText("Next", { exact: true }).last();
  await next.waitFor({ state: "visible", timeout: 60000 });
  await sleep(rand(3000, 5000));
  await humanClick(page, next);
  await sleep(rand(2500, 4000));

  const ok = page.getByText("OK", { exact: true }).last();
  if (await ok.isVisible({ timeout: 5000 }).catch(() => false)) {
    await humanClick(page, ok);
    await sleep(rand(1500, 2500));
  }

  const captionBox = page
    .locator('[role="dialog"] div[contenteditable="true"], div[aria-label*="caption"][contenteditable="true"]')
    .first();
  if (!(await captionBox.isVisible({ timeout: 10000 }).catch(() => false))) {
    const next2 = page.getByText("Next", { exact: true }).last();
    if (await next2.isVisible({ timeout: 3000 }).catch(() => false)) {
      await humanClick(page, next2);
      await sleep(rand(2500, 3500));
    }
  }
  if (!(await captionBox.isVisible({ timeout: 10000 }).catch(() => false))) {
    await screenshot(page, "caption-screen.png");
    throw new Error("Could not find the caption box — see instagram-debug/caption-screen.png");
  }
  await captionBox.click();
  await captionBox.fill(caption);
  await sleep(rand(800, 1500));

  await humanClick(page, page.getByText("Share", { exact: true }).last());
  console.log("  waiting for Instagram to finish publishing (up to 3 min)...");
  let shared = false;
  for (let i = 0; i < 36; i += 1) {
    await sleep(5000);
    const dialog = await page.locator('[role="dialog"]').isVisible({ timeout: 2000 }).catch(() => false);
    const busy = await page
      .getByText(/Sharing|Uploading|Posting/, { exact: true })
      .isVisible({ timeout: 1500 })
      .catch(() => false);
    if (!dialog && !busy) {
      shared = true;
      break;
    }
  }
  await screenshot(page, "after-share.png");
  if (!shared) throw new Error("Share did not complete — see instagram-debug/after-share.png");
}

/**
 * Comment order after publishing: full video link FIRST, app link SECOND.
 * Navigation uses the saved username so we always land on our own newest post.
 */
async function postComments(page, short) {
  const comments = [];
  if (short.fullVideoUrl) comments.push(`Full naat: ${short.fullVideoUrl}`);
  if (process.env.PLAY_STORE_URL) {
    comments.push(`📲 App: ${process.env.PLAY_STORE_URL}`);
  }
  if (!comments.length) return;

  const user = process.env.INSTAGRAM_USERNAME;
  if (!user) throw new Error("INSTAGRAM_USERNAME is required to find the new post");
  await page.goto(`https://www.instagram.com/${encodeURIComponent(user)}/`, {
    waitUntil: "domcontentloaded",
  });
  await sleep(rand(3000, 5000));

  const firstPost = page.locator('a[href*="/reel/"], a[href*="/p/"]').first();
  if (!(await firstPost.isVisible({ timeout: 15000 }).catch(() => false))) {
    await screenshot(page, "post-not-found.png");
    throw new Error("Could not find the new post — see instagram-debug/post-not-found.png");
  }
  const href = await firstPost.getAttribute("href");
  await page.goto(new URL(href, "https://www.instagram.com").toString(), {
    waitUntil: "domcontentloaded",
  });
  await sleep(rand(3000, 5000));

  for (const text of comments) {
    const box = page
      .locator(
        'div[aria-label="Add a comment…"][contenteditable="true"], ' +
          'div[role="textbox"][contenteditable="true"], ' +
          'textarea[placeholder*="comment" i]',
      )
      .last();
    if (!(await box.isVisible({ timeout: 15000 }).catch(() => false))) {
      await screenshot(page, "comment-box.png");
      throw new Error("Comment box not found — see instagram-debug/comment-box.png");
    }
    await humanClick(page, box);
    await box.fill(text);
    await sleep(rand(600, 1200));
    const post = page.getByRole("button", { name: "Post", exact: true }).last();
    if (await post.isVisible({ timeout: 3000 }).catch(() => false)) {
      await humanClick(page, post);
    } else {
      await page.keyboard.press("Enter");
    }
    await sleep(rand(2000, 3500));
    console.log(`  commented: ${text.slice(0, 70)}`);
  }
}

async function postShort(short) {
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch {
    throw new Error("Playwright is required for --upload: npm i playwright && npx playwright install chromium");
  }

  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });
  const page = context.pages()[0] || (await context.newPage());
  try {
    await ensureLogin(page);
    const videoPath = path.join(reels.ROOT, short.file);
    if (!fs.existsSync(videoPath)) throw new Error(`Short file missing: ${videoPath}`);
    await uploadShort(page, videoPath, reels.captionFor(short));
    // Comments are best-effort: a UI mismatch must never cause a duplicate post.
    await postComments(page, short).catch((err) => {
      console.warn(`  comments skipped: ${err.message}`);
    });
  } catch (err) {
    await screenshot(page, "error.png").catch(() => {});
    throw err;
  } finally {
    await sleep(rand(1500, 2500));
    await context.close();
  }
}

function printStatus() {
  const posted = reels.postedRecords();
  console.log(`Instagram — ${posted.length} Short(s) posted to the single account`);
  console.log(`Today: ${reels.uploadedToday().length}/${reels.dailyLimit()} posted\n`);
  for (const record of posted) {
    console.log(`  ${record.key}  ${record.channel}  ${record.type}  ${record.uploadedAt.slice(0, 10)}`);
    console.log(`    ${record.file}`);
  }
  console.log("\nNext up (custom first):");
  for (const item of reels.selectShorts({ count: 5 })) {
    console.log(`  ${item.key}  ${item.channel}  ${item.type}  ${item.label}`);
  }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.list) return printStatus();

  if (flags.upload) {
    if (reels.remainingToday() <= 0) {
      throw new Error(
        `Daily Instagram cap reached (${reels.dailyLimit()}/day). Try again tomorrow.`,
      );
    }
    let short;
    if (flags.key) {
      short = reels.selectShorts({ key: flags.key, count: 1, force: true })[0];
      if (!short) throw new Error(`No existing Short with key ${flags.key}`);
    } else {
      short = reels.selectShorts({
        jobId: flags.job,
        channel: flags.channel,
        count: 1,
        force: Boolean(flags.force),
      })[0];
    }
    if (!short) throw new Error("No available Short to upload");
    if (short.uploadedAt && !flags.force) {
      throw new Error(`${short.key} was already posted (use --force to repost)`);
    }
    console.log(`Uploading ${short.key} (${short.channel}, ${short.type}) to the configured account...`);
    await postShort(short);
    const receipt = reels.recordUpload(short);
    console.log(`Posted. Today: ${receipt.count}/${receipt.limit} (${receipt.remaining} left)`);
    return;
  }

  if (flags.start !== undefined || flags.end !== undefined) {
    throw new Error("This bot no longer builds clips — it uploads existing YouTube Shorts. Use --job/--key instead.");
  }

  const targets = reels.selectShorts({
    jobId: flags.job,
    channel: flags.channel,
    count: Number(flags.count || 2),
    force: Boolean(flags.force),
    key: flags.key,
  });
  if (!targets.length) {
    console.log("No available Shorts (everything is already posted, or try --force).");
    return;
  }

  console.log(`DRY RUN — ${targets.length} existing Short(s), nothing will be posted.\n`);
  for (const short of targets) {
    console.log(`[${short.jobId}] ${short.channel} ${short.type}: ${short.label}`);
    console.log(`  file: ${short.file}`);
    if (short.youtubeUrl) console.log(`  youtube: ${short.youtubeUrl}`);
    console.log("  --- caption ---");
    console.log(reels.captionFor(short));
    console.log("  ---------------\n");
  }
  console.log("Local preview only. To post the first candidate: npm run reels:upload");
}

main().catch((err) => {
  console.error(`\nFatal: ${err.message}`);
  process.exit(1);
});

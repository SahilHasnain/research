# Naat queue pipeline

Everything runs from this repo; the `naat-collection/apps/ai-service` code is used
only over HTTP (no changes there).

## Quick commands (npm)

`package.json` exposes shortcuts for all common commands. Pass extra arguments
after `--`:

```bash
npm run start                       # full processor (playlist sync + drain queue)
npm run once                        # one job only
npm run queue                       # status overview
npm run add -- https://youtu.be/... # enqueue a video
npm run playlist:sync               # import the configured playlist now
npm run reprocess                   # local re-detect/re-cut, no YouTube changes
npm run short                       # interactive custom Short (any time range)
npm run shorts                      # preview automatic Shorts uploads (dry run)
npm run shorts:upload               # actually upload them
npm run replace                     # preview old-video replacement (dry run)
npm run replace:upload              # publish rebuilt videos + retire old ones
npm run maintenance                 # one manual daily-maintenance run
npm run task:status                 # Windows scheduled-task status
npm run --                          # list every available shortcut
```

Commands without a `:upload`/`--confirm` suffix never change YouTube. See the
sections below for full details.

## Flow

0. If a playlist is configured (`queue/playlist.json`), `yt-dlp` enumerates it in
   playlist order and every downloadable video is added to the queue. Already
   queued videos are skipped; private/deleted entries are ignored. This happens
   automatically at the start of every processor run.
1. `yt-dlp` downloads the best audio → `download/<id>.mp3`
2. Audio is POSTed (multipart) to `http://localhost:8000/detect-segments`
   → explanation ("speech") segments saved to `download/<id>.detect.json`
3. Video is downloaded (max 1080p, merged mp4) → `download/<id>.mp4`
4. The **same** detected segments are removed from the video (and optionally audio)
   → `cut/<id> - <title>.mp4`. **If no explanation segments were detected**
   (`speechSegments` is empty), cutting is skipped and the original
   `download/<id>.mp4` is used as-is for every remaining step (the job is flagged
   `noExplanationSegments: true`).
5. MP3s are deleted; the detection JSON is kept so more clips can be cut later
   without re-running the model.
6. Both the no-explanation cut and teenage-voice version are uploaded to the
   **Teenage Voice channel**. Their URLs are stored separately as
   `teenNoExplanationYoutubeUrl` and `teenYoutubeUrl`; both variants share the
   destination's one-upload-per-alternate-day budget. New main-channel uploads
   are disabled.
7. A comment is left on the **original** naat video pointing at that upload
   (see [Source video comment](#source-video-comment)). **Also skipped for
   no-explanation jobs** — there is no main upload to link to.
8. The teenage-voice version is generated from the video's audio (+6 semitones) and
   uploaded to the **teenage channel** as a still-image video with the
   "TEENAGE VOICE" band artwork (see [Teenage voice upload](#teenage-voice-upload)).
9. A comment is added to the **teenage upload** linking back to the main
   `[No Explanation]` version (see [Teenage link-back comment](#teenage-link-back-comment)).
10. Two 60s vertical **Shorts** (start/end) are built from each video locally;
    uploading them is a separate opt-in step (see [60-second Shorts](#60-second-shorts)).

### No explanation detected

When the AI service reports an empty `speechSegments` array:

- nothing is cut; the original downloaded video (with its original audio) is used
- no `cut/<id> - <title>.mp4` is created and the downloaded source is not deleted
- **the main channel upload is skipped** (nothing was removed, so there is no
  "[No Explanation]" video to publish)
- **the source-video comment is skipped** (it links to the main upload)
- **only the teenage version** is built from the original audio and uploaded to
  the teenage channel
- its link-back comment is skipped too (no main video exists to point at)

Detection still runs exactly as before — only the cut and main-upload steps are
bypassed. The job is flagged `noExplanationSegments: true` in `queue/jobs.json`
and shows `[no explanation — original kept]` in `queue.cjs list`.

## Commands

```bash
node scripts/queue.cjs add <youtube-url>   # enqueue one video
node scripts/queue.cjs playlist <id|url>   # set the playlist that feeds the queue
node scripts/queue.cjs playlist sync       # import its videos now
node scripts/queue.cjs playlist status     # show the configured playlist
node scripts/queue.cjs playlist off        # disable playlist sync
node scripts/queue.cjs list                # status overview (shows the YouTube URL)
node scripts/process-queue.cjs             # sync playlist + drain the queue (cut + upload)
node scripts/process-queue.cjs --one       # single job
node scripts/process-queue.cjs --videos-only   # backfill video cuts for detected jobs
node scripts/process-queue.cjs --keep-audio    # also keep mp3 outputs
node scripts/process-queue.cjs --keep-video    # keep the downloaded source video
node scripts/process-queue.cjs --no-upload     # cut only, no YouTube upload
node scripts/process-queue.cjs --no-source-comment   # upload, don't comment on the source
node scripts/process-queue.cjs --no-teen              # skip the teenage-voice upload
node scripts/process-queue.cjs --no-playlist-sync     # skip playlist import for this run

# upload a finished job to the teenage channel by itself
node scripts/upload-queue-video.cjs <id> --channel teenage [--dry-run]

# comment on the original naat video by hand (dry run first!)
node scripts/comment-source-video.cjs <id> --dry-run
node scripts/comment-source-video.cjs <id>
node scripts/comment-source-video.cjs <id> --force    # ignore budget/already-commented

# upload / re-upload one finished job by itself
node scripts/upload-queue-video.cjs <id> [--dry-run]
node scripts/upload-queue-video.cjs <id> --privacy unlisted
node scripts/upload-queue-video.cjs <id> --force      # ignore existing upload + daily cap

# manual cuts from an existing detection file
node scripts/cut-video.cjs download/<id>.detect.json download/<id>.mp4 "cut/<name>.mp4"
node scripts/cut-explanation.cjs download/<id>.detect.json download/<id>.mp3 "cut/<name>.mp3"

# optional: keep a little of the explanation on both sides of each kept range
node scripts/cut-video.cjs download/<id>.detect.json download/<id>.mp4 "cut/<name> [pad .15].mp4" --pad 0.15
```

Cutting trims each kept range and concatenates them (`trim`/`atrim` +
`setpts=PTS-STARTPTS`), so there is **no padding** — the segment boundaries are
exactly what the AI service reports.

`--pad <sec>` (default `0`) grows every kept range by `<sec>` on **each** side,
i.e. it keeps that much of the explanation. Ranges are clamped to the media and
merged when they would overlap, so no frame/audio is ever duplicated.

Every kept segment gets the same fade treatment as the naat-collection
`cut-audio-cron` worker (`FADE_DURATION = 0.3`):

- `afade=t=in:st=0:d=0.3` on every segment except a first segment that starts at 0
- `afade=t=out:st=(segLen-0.3):d=0.3` on every segment, including the last one

This makes the joins between segments smooth instead of hard audio jumps.

## Playlist source

Set the playlist once with `node scripts/queue.cjs playlist <playlist-id|url>`.
The id is stored in `queue/playlist.json`. From then on, every queue run (the
logon task and each 30-minute run) calls `syncPlaylist()` before processing:

- videos are imported in **playlist order**, all downloadable entries
- a video id already in `queue/jobs.json` is never queued twice, regardless of
  its status (pending, done, uploaded, failed)
- private/deleted/unavailable entries and non-video rows are skipped
- enumeration uses `yt-dlp --flat-playlist`, so no YouTube API quota is spent
- new jobs carry `source: "playlist"`, `playlistId` and `playlistPosition` so
  their origin is traceable
- a temporary playlist/network failure is logged and ignored — the existing
  queue still runs

Use `queue.cjs playlist off` to stop auto-sync. `--no-playlist-sync` skips it
for a single manual run.

## YouTube upload

Unattended YouTube publishing is controlled by the local web UI (Filters →
YouTube automatic uploads) and stored in `queue/youtube-auto-settings.json`.
It defaults to **off**. When off, `process-queue.cjs` keeps processing files
locally but does not automatically upload full videos or teenage versions, and
the scheduled daily publisher skips its replacement/Shorts upload phase.
Explicit player **Force Upload** and manual upload commands remain available.

Uploads go through `yt/upload-video.cjs` (tokens, receipt, Play Store comment)
and are driven by `scripts/upload-queue-video.cjs`, which
builds the metadata from the job and records the result back into
`queue/jobs.json`.

- **channel** `main` → `GOOGLE_REFRESH_TOKEN`, title `[No Explanation] <title>`
- **privacy** `public` (override with `--privacy unlisted|private`)
- **comment** upload-time comments are configurable: `NAAT_UPLOAD_COMMENT_MODE=on|app|full|off`
  (default `on`) and `NAAT_UPLOAD_COMMENTS_PER_DAY=1` (default). Full uploads post the
  app/Play Store comment; Shorts post the full-video link comment. Use `--no-comment` to
  skip for a run.
- **thumbnail** the source video's own artwork is fetched (`maxresdefault` →
  `sddefault` → `hqdefault` → `mqdefault`), then `scripts/lib/thumbnail-render.ps1`
  stamps the **band** style on it — bottom gradient, accent rule, yellow
  "NO EXPLANATION" — producing `download/<id>-thumb.jpg` (1280x720). The raw
  original stays at `download/<id>.jpg` so it can be re-rendered.
  Files under 5 KB or over 2 MB (YouTube's limit) are skipped; a missing or
  failed render falls back to the plain original, the upload still happens.
- **resumable transfer**: the upload is a resumable session in 16 MB chunks
  (`Content-Range`), so a dropped connection (ECONNRESET) resumes from the last
  byte the server acknowledged instead of restarting a 500 MB request
- **idempotent**: a job that already has `youtubeUrl` is skipped unless `--force`
- **daily cap + cadence**: at most **1 upload per channel per calendar day**, and only on
  **alternate days** (at least one full calendar day gap between upload days per channel).
  Defaults: `NAAT_UPLOADS_PER_DAY=1`, `NAAT_TEEN_UPLOADS_PER_DAY=1`,
  `NAAT_UPLOAD_ALTERNATE_DAYS=on`. Tracked by video id in `queue/uploads.json` (idempotent,
  so a retried upload cannot use two slots). When the gate blocks, `uploadPending()` returns
  nothing and the queue processor defers uploads — jobs stay `pending` for the next allowed
  day. The wrapper exits 3 (a deferral, not a failure) if called anyway; `--force` overrides.
  This is separate from YouTube's own quota (~6 videos/day).
- **retries**: 3 attempts per job in the pipeline (`NAAT_UPLOAD_ATTEMPTS`), and
  `done` jobs without `youtubeUrl` are picked up again by the next queue run
  (an upload failure is recorded as `uploadError`, the cut video is kept)
- **quota**: `videos.insert` costs 1600 units, so ~6 uploads/day on the default
  10,000-unit quota

Receipts and per-job metadata live in `yt/queue-uploads/<id>.meta.json` and
`…-result.json`.

## Teenage voice upload

Every main upload also gets a teenage-voice sibling on the **teenage channel**.
The pipeline (`ensureTeenVideo()` / `teenUploadJob()` in `process-queue.cjs`)
builds it from the already-cut video, so the explanation is removed here too:

1. the cut video's audio is extracted to a temporary `.m4a`
2. pitch-shifted **+6 semitones, tempo unchanged**, using exactly the
   naat-collection convention (`asetrate=44100*ratio`, `aresample=44100`,
   `atempo=1/ratio`, AAC 256k) — see `scripts/lib/teen-voice.cjs`
3. the audio is married to the **"TEENAGE VOICE" band artwork**
   (`download/<id>-teen-thumb.jpg`) as a still-image MP4
   (`libx264 -preset ultrafast -tune stillimage`, AAC 192k, 1280x720) →
   `cut/<id> - <title> [teenage voice].mp4`
4. the temporary audio files are deleted immediately; only the MP4 and the
   artwork stay on disk
5. the MP4 is uploaded to the **teenage channel** with
   `upload-queue-video.cjs <id> --channel teenage`: title
   `[Teenage Voice] <title>`, **public**, the same Play Store app comment, and
   the teen thumbnail. The original/source naat video is **not** commented on
   for teenage uploads.
6. a **comment is added to the teenage upload** linking back to the main
   `[No Explanation]` version (see [Teenage link-back comment](#teenage-link-back-comment)).

State lives beside the main upload in `queue/jobs.json`:
`teenVideoOutput`, `teenThumbPath`, `teenSemitones`, `teenYoutubeUrl`,
`teenYoutubeVideoId`, `teenUploadedAt`, `teenUploadReceipt`,
`teenThumbnailSet`, `teenUploadError`, `teenCommentStatus`, `teenCommentUrl`,
`teenCommentId`, `teenCommentError`.

Command and caps:

```bash
node scripts/process-queue.cjs --no-teen          # skip the teenage channel
node scripts/process-queue.cjs --no-teen-comment  # skip only the link-back comment
node scripts/upload-queue-video.cjs <id> --channel teenage --dry-run
node scripts/comment-teen-video.cjs <id> --dry-run  # preview the comment text
```

- **separate daily budget/cadence**: at most **1 teenage upload per day**, on **alternate days**
  (`NAAT_TEEN_UPLOADS_PER_DAY=1`, `NAAT_UPLOAD_ALTERNATE_DAYS=on`), tracked under `teenage` in
  `queue/uploads.json` — a teenage upload never consumes a main-channel slot
  (and vice versa). `--force` overrides.
- a teenage upload is retried on the next queue run while its
  `teenYoutubeUrl` is missing; failures are recorded as `teenUploadError` and
  never affect the main upload or the source comment
- YouTube has no audio-only uploads, hence the still-image video. The teen MP4
  is small (the image never changes), so the daily budget, not disk, is the
  limit.

## Teenage link-back comment

After every teenage upload, `scripts/comment-teen-video.cjs <id>` posts a comment
**on the teenage video itself** pointing at the main `[No Explanation]` version.
It runs automatically as part of the normal flow (unlike the source-video
comment, this is our own video, so no opt-in env is needed).

- posted by the **main channel** via `yt/comment-external.cjs` with `--channel main`
  (the teenage video belongs to a different channel, so the "never comment on
  our own upload" guard does not fire)
- the duplicate check skips posting if the main channel already has a top-level
  comment there — a crashed run can never create a second comment
- text is built by `scripts/lib/teen-comment.cjs`: quotes the naat title, rotates
  through four phrasings, and contains exactly one link (no hashtags/emoji)
- **3 comments/day** cap by default (`NAAT_TEEN_COMMENTS_PER_DAY`, default `3`) in
  `queue/teen-comments.json`; deferrals stay `pending` and retry on a later run. Set to `0`
  to disable.
- **skipped for no-explanation jobs** — there is no main upload, so there would
  be no `[No Explanation]` video to link to
- `--no-teen-comment` disables it for a run; `--force` / `--dry-run` behave like
  the source-comment wrapper

Status is stored in `queue/jobs.json` as `teenCommentStatus` (`commented`,
`skipped`, `pending`) with `teenCommentId`, `teenCommentUrl`, `teenCommentedAt`
and `teenCommentError`. `queue.cjs list` shows `[teen comment: linked]`.

## Source video comment

Opt-in: comments are enabled by `NAAT_SOURCE_COMMENT=on` in
`scripts\run-queue.cmd` (currently on). Run
`scripts/comment-source-video.cjs <id> --dry-run` to preview the exact text;
manual runs of that script always post.

After a successful upload the pipeline leaves **one** comment on the original
naat video (the source id) linking to our no-explanation cut:

```
Assalamu alaikum. I removed the explanation part from "<naat title>" and kept
only the naat — sharing in case someone wants to listen without the talk in
between: https://youtu.be/<our video>
```

YouTube treats repeated comments containing links as spam, so the comment text
is not fixed:

- it quotes the naat's own title, so no two comments are identical
- one of four phrasings is chosen per video (stable hash of the id), rotated so
  consecutive videos do not repeat
- exactly one link, no hashtags, no emojis, no "subscribe" wording
- at most **3 per day** by default (`NAAT_SOURCE_COMMENTS_PER_DAY`, default `3`), counted in
  `queue/source-comments.json`; set `0` to disable
- never on our own videos; skipped when the source has comments disabled or
  when our channel already has a top-level comment on it
- one comment per source video, status kept in `queue/jobs.json`
  (`sourceCommentStatus` = `commented` | `skipped` | `pending`)

The mechanics live in `yt/comment-external.cjs` (checks the source video, walks
its comment threads, posts one top-level comment) and
`scripts/comment-source-video.cjs` (text, budget, queue state). Skipped and
failed comments never affect the upload; `pending` ones are retried by the next
queue run, and `done` jobs whose comment is still owed are picked up even when
there is nothing left to cut.

Cost: `commentThreads.list` ≈ 1 unit per page, `commentThreads.insert` = 50
units — negligible next to the 1600-unit upload.

Note: the AI service container's Appwrite poller currently fails with
`402 Payment Required — project is in readonly mode`, so the queue-based worker
path is unusable; the HTTP endpoint still works and is what this pipeline uses.

## Reprocess with an updated model

When the AI model is retrained/replaced, cached detections and the cuts built
from them are stale. Rebuild the **local** deliverables without touching
YouTube:

```bash
node scripts/queue.cjs reprocess all          # every completed, uploaded job
node scripts/queue.cjs reprocess <id> [id...]  # specific jobs
node scripts/queue.cjs reprocess status
node scripts/process-queue.cjs --reprocess --no-playlist-sync
```

`reprocess all` selects jobs with `status: done` that have a main or teenage
upload, deletes the cached MP3, detection JSON, cut video and teenage MP4, and
sets those jobs back to `pending`. The chosen ids are persisted in
`queue/reprocess.json` so an interrupted run can be resumed.

`--reprocess` runs **only** those ids: it re-downloads audio/video, re-detects
with the current model, re-cuts the video (or keeps the original when no
explanation segments are found), and rebuilds the teenage MP4. Uploads, source
comments, teenage link-back comments and playlist sync are all disabled, so
`--no-upload`/`--no-playlist-sync` are implicit. YouTube URLs, upload receipts
and comment states in `queue/jobs.json` are preserved.

Each job is removed from `queue/reprocess.json` only after its files are
rebuilt; failures stay on the list and retry on the next `--reprocess` run.
Because detection runs on CPU, reprocessing many long naats can take hours —
the command is safe to run in the background, and the normal processor lock
prevents the scheduled task from overlapping it. To publish these rebuilt files
and remove the old YouTube versions, continue with
[Replacing the old uploads](#replacing-the-old-uploads-phase-3).

## Replacing the old uploads (phase 3)

After `--reprocess` has rebuilt the local files, you can publish them and retire
the stale YouTube versions. This is a **separate manual step** — local
reprocessing never touches YouTube:

```bash
node scripts/replace-uploads.cjs all            # preview the plan (dry run)
node scripts/replace-uploads.cjs all --confirm  # upload, relink, delete
node scripts/replace-uploads.cjs <id> [id...] --confirm
```

For each job, in this order:

1. upload the rebuilt main video (with the standard thumbnail and Play Store
   comment). `--replace` allows a second upload but **still obeys the daily cap**;
2. rewrite the **existing** source-video comment with the new main URL via
   `yt/update-comment.cjs` — the comment id stays the same, so no duplicate
   link comment is created;
3. only if that update succeeded, delete the **old** main video with
   `yt/delete-video.cjs`;
4. upload the rebuilt teenage video;
5. post a fresh link-back comment on the **new** teenage video (the old comment
   disappears with the old video, so there is nothing to update there);
6. delete the old teenage video.

Safety:

- every delete uses the id stored in `queue/jobs.json` — no title matching
- the deleter confirms the video still belongs to the right channel and its
  title starts with `[No Explanation]` / `[Teenage Voice]`
- a failed source-comment update blocks deletion of the old main video, so no
  live comment is ever left pointing at a deleted video
- before overwriting the live URLs, the old ids and receipts are stashed in the
  job (`replacedMainVideoId`, `replacedTeenVideoId`, `replacedSourceCommentId`)
  and the receipts are copied with a `-previous` suffix
- a partial run is safe to re-run: completed uploads are skipped, the remaining
  comment update / deletions are retried, and teenage comments are not duplicated
- `--confirm` is required; without it nothing is changed

Only jobs marked `reprocessedAt` are selected, so newly queued playlist videos
are never mistaken for replacements. Daily caps still apply (1 main + 1
teenage), so replacing ~10 jobs takes over a week. Jobs already replaced are
skipped; use `--force` to bypass the caps and that marker. State fields:
`replacementDoneAt`, `replacementMainUrl`, `replacementTeenUrl`,
`replacementError`. See [Unattended rollout](#unattended-rollout-daily-task) to
let the daily task handle this automatically.

## Custom Short from a chosen time range

For a one-off clip from an exact part of a video:

```bash
node scripts/custom-short.cjs
```

The command is interactive:

1. choose the channel (`main` or `teenage`);
2. pick one of that channel's local full videos (by number or part of its title —
   if several match, you are asked to choose; nothing is guessed);
3. enter the range as `START-END`, e.g. `5:33-6:29` (also accepts `1:05:33` or
   plain seconds). Clips must be 2–180 s and inside the video.

It then shows the channel, video, range, output file and final title, and asks
`Build and upload? [y/N]` before doing anything. The clip is cut from the
**channel's own video** (main cut for `main`, teenage-voice MP4 for `teenage`),
center-cropped to 1080x1920, and uploaded publicly. Its description links to the
**full video first** and the app second; because YouTube comments are capped, the
only automatic comment is the full video link (no Play Store comment). Title
format:

```text
[Teenage Voice] Tu Shamm e Risalat Hai - ... | Short 5:33-6:29
```

It shares the normal Shorts budget (`queue/short-uploads.json`, 5/channel/day
with a 1-hour gap) and refuses to build anything when the channel's cap or gap
blocks it. `--dry-run` shows the plan without building or uploading; `--force`
ignores the cap/gap. Upload
records are appended to the job's `customShorts` array, and the clip is saved
in `cut/<id> - <title> - custom <start>-<end>.mp4`.

## Unattended rollout (daily task)

`Naat Maintenance` (installed by `scripts/install-maintenance-task.ps1`) first
fires at **00:01**, just after the budget files roll over and just before the
main queue task's :05 run, then repeats every 2 hours as a retry safety net:

1. **Replacement phase** — while any `reprocessedAt` job still lacks
   `replacementDoneAt`, it runs `replace-uploads.cjs all --confirm` with the
   normal 1 main + 1 teenage cap.
2. **Shorts phase** — once every replacement is done, it writes
   `queue/daily-limits.json` with `main: 1, teenage: 1` and runs
   `upload-shorts.cjs all --confirm`. Candidates are ranked **most-recent
   Instagram post → web rank (1 = highest) → full-video YouTube URL available →
   custom Shorts → auto first/last-minute Shorts**. A ranked Short keeps its
   rank until it has been uploaded on that platform; customs are still preferred
   over autos. Shorts default to **5/channel/day** with a **1-hour gap per
   channel**; lower `NAAT_SHORTS_PER_DAY` if your YouTube quota is still the
   default 10,000 units/day. The normal processor reads the same full-upload
   budget, so it slows down automatically.

The override is date-stamped and expires by itself. `queue/maintenance-last-run.json`
only closes the day when the run **succeeded**; a network outage or upload error
leaves it open so a later 2-hourly trigger retries. Before any upload the runner
waits for DNS/TLS to `oauth2.googleapis.com` (up to ~5 min). Logs go to
`queue/logs/maintenance-<date>.log`. Check with:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/task-status.ps1
Get-ScheduledTaskInfo -TaskName "Naat Maintenance" | Select NextRunTime,LastRunTime
```

Both phases can still be run manually at any time with the commands above.

## 60-second Shorts

For every video (main cut and teenage version) the pipeline builds **two 60s
vertical Shorts** locally: the first minute and the last minute. Framing is a
center crop to 9:16, scaled to 1080x1920 (`scripts/lib/shorts.cjs`), with the
channel's branded strip overlaid at the top: **NO EXPLANATION** on main Shorts
and **TEENAGE VOICE** on teenage Shorts. The strips are reusable PNG assets in
`scripts/assets`, generated by `scripts/lib/render-short-bands.ps1`. Building is
free, so it is part of normal processing and reprocessing:

```text
cut/<id> - <title> - short start.mp4
cut/<id> - <title> - short end.mp4
cut/<id> - <title> [teenage voice] - short start.mp4
cut/<id> - <title> [teenage voice] - short end.mp4
```

Paths are stored as `shortStartPath`, `shortEndPath`, `teenShortStartPath`,
`teenShortEndPath`. To backfill Shorts for videos already on disk:

```bash
npm run shorts:build          # node scripts/queue.cjs shorts all
npm run shorts:rebuild        # add --force to regenerate existing files
```

Custom Shorts use the same strip for the chosen channel.

**Uploading is opt-in and quota-controlled.** Each upload costs 1600 YouTube
quota units, so shorts have their own budget of **5 per channel per day** with
at least **1 hour between uploads on the same channel**
(`NAAT_SHORTS_PER_DAY`, `NAAT_SHORTS_MIN_GAP_HOURS`, `queue/short-uploads.json`):

```bash
node scripts/upload-shorts.cjs all            # preview
node scripts/upload-shorts.cjs all --confirm  # upload
node scripts/upload-shorts.cjs all --confirm --channel teenage
```

Five per channel can exceed a default 10,000-unit quota, so lower
`NAAT_SHORTS_PER_DAY` if you hit quota errors. `--force` is the only way to
bypass the cap/gap.

YouTube priority follows Instagram recency first: if Shorts **a, b, c, d, e**
were posted to Instagram with **e** last, YouTube considers **e** first. After
that come web-ranked Shorts, then ones with a full-video URL, then customs, then
auto first/last-minute Shorts. Instagram-posted Shorts keep no stored rank, but
their recency still drives YouTube order.

Titles are `[No Explanation] <title> | Short 1/2` / `2/2` (or `[Teenage Voice] …`).
The description links to the **full video first** (`Full naat: …`), then the app
(`App: …`), and carries `#shorts`. To conserve the limited YouTube comment
budget, Shorts get **only** the full-video comment — no Play Store comment. Upload state
is stored per job in `shortUploads` (`main-start`, `main-end`, `teenage-start`,
`teenage-end`). Completed uploads are skipped; capped ones are deferred to the
next run. `--force` bypasses the cap and the "already uploaded" check.

## Local Shorts player (web)

A distraction-free, local-only player for every short already on disk:

```bash
npm run shorts:web          # builds the React app, then opens http://127.0.0.1:8787
```

The server (`scripts/shorts-server.cjs`) binds to **localhost only**, reads
`queue/jobs.json`, and streams the MP4s with HTTP Range support so seeking works.
No YouTube calls, no uploads, no network access outside your machine. For UI
development: `npm run shorts:web:api` in one terminal and `npm run shorts:web:dev`
in another (Vite proxies `/api` and `/media` to port 8787).

To start both dev servers automatically at logon, run:

```bash
npm run dev:install-startup          # hidden per-user Startup launcher, no admin needed
npm run dev:install-startup -- -StartNow   # install and run it once immediately
```

The launcher installs `naat-dev-servers.vbs` in the current user's Startup
folder and calls `scripts/start-dev-servers.ps1`, which skips any server whose
port is already listening. The frontend is pinned to **5174** (because 5173 is
busy) and Vite proxies `/api` and `/media` to the API on 8787. Logs go to
`queue\logs\dev-*.log`. There is no Task Scheduler entry with this method; from an elevated shell,
`npm run task:install-dev` registers a real **Naat Dev Servers** logon task
instead.

The feed is a vertical scroll-snap list; the visible video autoplays muted and
the others pause. **All player UI stays visible at all times** — nothing fades or
auto-hides, and there are no on-video arrow buttons. Navigate with the scroll
wheel/trackpad or the keys below. Keys: `↑/↓` (or `J/K`) next/previous, `Space` play/pause, `M` mute,
`F` fullscreen, `/` filters, `Esc` close filters. `T` switches the channel filter
between teenage and main/no-explanation in any mode. Channel/status filters and
search live behind the ☰ button. Watch position is saved per Short in browser
`localStorage` and restored when you return. The small ↗ badge opens the YouTube
upload when one is recorded in the queue.

### Audio mode

The **Shorts / Audio / Videos / Customs** toggle at the top-left switches modes.
Audio is a focused listening view. It streams the audio from the exact full MP4s used for uploads —
`videoOutput` (main cut) and `teenVideoOutput` (teenage voice) — through a plain
HTML `<audio>` element, so there is no video layer to go black and no external
player dependency. A branded artwork panel shows the channel and title, with a
seek bar, play/pause, previous/next and volume controls underneath. A scrollable
list on the right shows every track with a thumbnail; the current row is
highlighted. The large artwork panel uses the same thumbnail as a background.
Thumbnails are extracted locally from the MP4s on first request and cached in
`queue/thumbs/` (served by `/api/thumb/...`), so nothing is uploaded.

Keys: `J`/`L` seek 10 s back/forward, `↑`/`↓` adjust volume, `←`/`→` change
track, `Space` toggles playback, `M` mutes, `T` switches channel, `/` opens
filters, `Esc` closes filters. Playback position is saved per track in
`localStorage` (`naat-audio-progress-v1`) and restored when you return. Autoplay
is deliberately off — browsers block unmuted autoplay, so use the large play
button. Everything stays local: sources are `/media/...` URLs served by the
localhost-only API.

### Video mode

**Videos** is the simple fourth mode. It plays the same full local MP4s through
one plain `<video>` element with native controls — no custom overlay, no
auto-hiding UI, and no autoplay. Sound starts on, not muted. A compact playlist
on the right switches between tracks; the current row is highlighted. Click the
picture once or press `Space` to start playback. Use `↑/↓` for previous/next,
`J`/`L` to seek back/forward 10 s, `←`/`→` to seek 5 s, `Space` or `K` to
play/pause, `F` to enter or leave fullscreen, `M` to mute, `T` to toggle channel,
and `/` for filters. `Esc` closes filters or lets the browser leave fullscreen.
When a video ends, the next one is selected.
**✂ Make Short** is available under the player here too, with the same form and
background queue as Audio mode. Like Audio mode, sources are `/media/...` URLs
from the localhost-only API.

#### Queueing a custom Short from Audio or Video mode

The **✂ Make Short** button under the controls opens a small form for the current
track or video. Start/End accept `m:ss` (or `h:mm:ss`) and are prefilled from the playhead
for 60 seconds; **Start at playhead** re-grabs the current position. Ranges must
be 2–180 s and inside the file. **Queue Short** POSTs to `POST /api/custom-short`
and returns immediately — the encode runs in a background worker, so you can
fire off several ranges within seconds. The form auto-advances to the next
contiguous chunk after each submit. Up to two encodes run at once; the rest wait
in the queue. The UI polls `GET /api/custom-shorts` every second and shows each
item as **Queued → Building… → Ready** (or **Failed**), with a **View →** button
once it lands in the Shorts feed.

Each finished clip is a 1080×1920 encode with the same branded strip from the
channel's own full MP4, stamped into `job.customShorts` in `queue/jobs.json`.
This is a **local build only** — no YouTube call, and the daily upload caps are
untouched. Re-queuing the same range reuses the existing file instead of
duplicating the queue entry. The build queue itself lives in server memory, so
restarting the server clears the progress list (finished clips stay in the feed).

**Also queue on the other channel** is ticked by default. Each submit then
queues the same range on the sibling channel (main ↔ teenage) as a separate job
with its own branded strip and its own status row; the API reports a channel as
skipped if that channel has no local full MP4. Untick it for a single-channel
build. Re-submitting an identical range never creates a duplicate row.

### Customs mode — all custom Short documents

The **Customs** mode button shows custom Short records from **all naats** in one
place. It reads `GET /api/custom-documents`, which merges `job.customShorts` from
`queue/jobs.json` with the in-memory build queue. It opens on **Main** only and
shows **Not uploaded** clips by default; switch to **Teenage** with the Channel
filter or `T`, and choose **Uploaded** in Status any time to see posted ones.

Cards are grouped under their naat. Filter by naat (dropdown, or **Focus** on a
group), by status, by channel with `T`, or by free-text search over ranges and
files. A locally built Short that is not uploaded yet shows no status word;
once it is uploaded to YouTube or posted to Instagram it shows **✓** instead.
Only `Queued`, `Building…`, and `Failed` keep their text labels. **View Short ↗**
opens that clip in a modal over the Customs list with native video controls and
sound on by default (not muted); **Audio** opens the matching full track for
that naat and channel. Close the modal with **✕**, the backdrop, or `Esc`;
**Open in Shorts feed →** switches to the full-screen Shorts player if you want
it later.

The numeric **Rank** field on a custom Short card does not start a separate
upload queue — it saves `shortRank` in `queue/jobs.json`, where **1 is highest**.
Lower ranks are selected first by both the Instagram Reel selector and the
YouTube Shorts uploader, ahead of other customs and autos, until that Short is
uploaded or posted on **either** platform. Once that happens the rank is removed
from `queue/jobs.json`, the card shows **✓**, and its rank controls disappear.
Edit the number and press **Set** (or `Enter`) at any time while it is still
pending; blank, `0`, or **Reset** clears it. Shorts whose naat has a full-video
YouTube URL are preferred next, which keeps caption/comment links working. The
view polls every second while a build is pending and every five seconds
otherwise, so queued jobs appear on their own once built. Keys: `↑/↓` (or `J/K`)
cycle naats, `Enter` opens the first ready Short in a modal, `/` filters, `Esc`
closes the modal or resets filters to **Main / Not uploaded**.

Every main-channel card also has **Force IG ↗**, and the same button appears in
that Short's modal player. Pressing it is an explicit approval: the localhost
API starts the real Instagram bot for that exact Short immediately, bypassing
the 12/day cap and the 2-hour minimum gap. Forced uploads do not count toward
the daily cap, but auto uploads still respect the 2-hour gap after any upload,
including a forced one. Only one web-forced upload runs at a time;
the button shows **Posting…** while it is active, and the result appears in the
Customs notice or inside the modal footer. Output is logged to
`queue/logs/instagram-force-<timestamp>-<key>.log`.

## Instagram uploads (existing Shorts only)

`scripts/instagram-reel-bot.cjs` does **not** create Reels. It uploads the 9:16
MP4s that are already prepared for YouTube, read straight from `queue/jobs.json`:

Ranking (same `shortRank` the Customs view edits):

1. **Web-ranked custom Shorts first** — rank `1` is highest; set or reset in
   Customs at any time.
2. **Shorts with a full-video YouTube URL** — so captions/comments can link to
   the full naat.
3. **Other custom Shorts** (`job.customShorts`) — the clips you cut yourself.
4. **Auto Shorts only as fallback** — the first/last-minute files
   (`shortStartPath`, `shortEndPath`, `teenShortStartPath`, `teenShortEndPath`).

A rank stops applying once that key has been uploaded to YouTube or posted to
Instagram; the saved rank is cleared from `queue/jobs.json` at that point.
Instagram is **main-only** now: teenage Shorts remain in the YouTube/local
pipeline but are never selected or posted here.

Credentials and caption defaults are loaded (never printed) from
`D:/Projects/naat-collection/.env.naat-collection`: `INSTAGRAM_USERNAME`,
`INSTAGRAM_PASSWORD`, `PLAY_STORE_URL` and `TITLE_PREFIX`. Shell
environment variables override the file.

```bash
npm run reels                                   # next Shorts (DRY RUN)
npm run reels -- --job=tsOgTlK9ZH8               # one naat
npm run reels -- --count=3                       # next three main Shorts
npm run reels -- --key=<short key>               # preview an exact Short
npm run reels:list                              # posted history + next up
npm run reels:upload                            # EXPLICIT opt-in: next Short
npm run reels:upload -- --job=...                # a Short from one naat
npm run reels:upload -- --key=<short key>        # an exact Short
npm run reels:upload -- --key=<key> --force      # bypass daily cap and 2h gap
```

The default is a dry run: it lists candidates in rank order, prints each
caption, writes no media and opens no browser. Posted keys are skipped unless
`--force` is given. `--channel=teenage` is rejected with a clear error; main is
the only Instagram channel. Post history and the daily counter live in
`queue/reels.json`.

Captions put the **full video link first** (`Full naat: …`) and the app second
(`App: …`). After a successful post the bot adds two comments: the full video
link first, then **`check the bio for the app link.`** instead of a second URL. Set
`NAAT_INSTAGRAM_APP_COMMENT` to override that text, or to an empty string to skip
the second comment. Comment posting is best-effort — a UI mismatch is logged and
never causes a duplicate upload.

Posting uses a persistent Playwright profile (`scripts/instagram-profile/`), a
human-like click sequence, a pause for security challenges, and an `uploadedAt`
marker written only after Instagram confirms. Security challenges and the final
publish wait now each allow **up to 10 minutes** before failing. The shared cap
is **12 posts/day** with **at least 2 hours between successful posts** (1 reel/2h)
(`NAAT_REELS_PER_DAY` and `NAAT_INSTAGRAM_MIN_GAP_HOURS` override them; set the
cap to `0` to make every trigger a successful no-op).

Scheduled runs retry transient network failures up to **3 attempts** with
escalating 2/4-minute backoff, which keeps the worst case around 36 minutes
inside the 45-minute task limit (`NAAT_INSTAGRAM_RETRY_ATTEMPTS` /
`NAAT_INSTAGRAM_RETRY_DELAY_MS` override these).

Manual posting still requires the explicit `--upload` flag. In addition, the
scheduled `Naat Instagram Upload` task (see below) calls that same flag four
times a day, so unattended posting DOES happen — triggers post at most one Short
every 2 hours, up to the daily cap, and the others become successful no-ops
because of the cap or the gap. Extra triggers give a failed run a chance to retry
later in the day.

Playwright is resolved from `D:/Projects/naat-collection/node_modules` via
`NODE_PATH` (the browser is already installed there); no local copy is needed.

## Scheduled tasks (this project only)

| Task | When | What it runs | Log |
|---|---|---|---|
| `Naat Research Queue` | Logon + every 30 min | `run-queue-hidden.vbs` -> `scripts/process-queue.cjs` | `queue/logs/` |
| `Naat Maintenance` | 00:01 + every 2 h retry | `run-maintenance-hidden.vbs` -> `scripts/daily-maintenance.cjs` (replacements, then ranked/full-video/custom-first YouTube Shorts) | `queue/logs/maintenance-<date>.log` |
| `Naat Instagram Upload` | 08:00, 12:00, 15:00, 19:00 | `run-instagram-hidden.vbs` -> `scripts/instagram-daily.cjs` -> `instagram-reel-bot.cjs --upload --key=...` (1 reel/2h, 12/day max, ranked/full-video/custom-first **main** Shorts; other triggers no-op) | `queue/logs/instagram-<date>.log` |

Install or repair the tasks with:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-maintenance-task.ps1 -NoStart
powershell -ExecutionPolicy Bypass -File scripts/install-instagram-task.ps1
```

The Instagram installer registers the task but does **not** start it; pass
`-StartNow` only when you deliberately want an immediate post. Setting
`NAAT_REELS_PER_DAY=0` in the environment makes every trigger a successful no-op.
Scheduled tasks from other projects (`NaatReelUploader`, `Naat Shorts Daily
Upload`, etc.) are unrelated and not part of this setup.

## Planned work backlog

Small planned jobs that are **not** part of the video pipeline live in
`queue/tasks.json` and are managed with a tiny CLI:

```bash
node scripts/tasks.cjs list                 # all tasks
node scripts/tasks.cjs list planned         # only planned
node scripts/tasks.cjs show instagram-reel-bot
node scripts/tasks.cjs set shorts-cross-channel-sync active "started UI work"
node scripts/tasks.cjs add "another idea" --priority=low --notes="details"
node scripts/tasks.cjs rm <id>
```

The original entries and their follow-ups are complete:

- `instagram-reel-bot` — implemented above. It uploads the main-channel Shorts
  that already exist for YouTube (web rank, full video, custom, then auto) to
  one account, never posts teenage Shorts, and only posts with `--upload`.
- `shorts-cross-channel-sync` — the ✂ Make Short form has a default-ticked
  **Also queue on the other channel** checkbox. `POST /api/custom-short` accepts
  `syncOtherChannel`, enqueues a separate job for the sibling channel (main ↔
  teenage) with its own branded strip, and reports any channel skipped when no
  local video exists. Repeated submits reuse the same queue row.
- `prefer-custom-shorts-over-auto-shorts-for-youtub` — the YouTube Shorts
  uploader now uses the same ranked/full-video/custom-first ordering.
- `web-priority-shorts` — the numeric **Rank** field on a Customs card sets a
  persistent `shortRank` used by both selectors until the Short is uploaded or
  posted on either platform; it is then cleared, the card shows **✓**, and the
  rank controls are hidden. **Reset** also clears it. `View Short` opens in a
  modal.

No backlog items remain in this list.

New planned work can be added with `tasks.cjs add`. Nothing in the backlog runs
automatically or makes external calls.

## Background task (Windows logon)

`install-startup-task.ps1` registers the scheduled task **Naat Research Queue**
which drains `queue/jobs.json` automatically:

```powershell
# one-time setup (registers + starts it immediately)
powershell -ExecutionPolicy Bypass -File scripts\install-startup-task.ps1

# check state + tail the newest log
powershell -ExecutionPolicy Bypass -File scripts\task-status.ps1

# remove it again
powershell -ExecutionPolicy Bypass -File scripts\uninstall-startup-task.ps1
```

How it runs:

- triggers: **at logon** (+2 min delay, so PATH/Docker/AI service are up) and
  **every 30 min** afterwards (`-RepeatMinutes` to change)
- hidden — `wscript.exe` → `scripts\run-queue-hidden.vbs` → `scripts\run-queue.cmd`,
  no console window
- logs every run to `queue\logs\queue-<timestamp>.log` (20 newest kept)
- only one instance at a time: Task Scheduler `IgnoreNew` plus the lock file
  `queue\.processor.lock` used by `process-queue.cjs`
- a run killed mid-job (service restart, reboot) is resumed next time, because
  `pending` / `detecting` / `video-pending` jobs are all re-processed
- detection is retried up to 5 times (`NAAT_DETECT_ATTEMPTS`), waiting for
  `/health` between attempts — survives AI container restarts
- jobs are only marked `failed` after all retries; requeue one with
  `node scripts/queue.cjs set <id> pending`
- uploads happen in the same run, right after the cut; each run also uploads any
  `done` job that still has no `youtubeUrl` (failed uploads retry automatically),
  but never more than **1 main-channel upload per calendar day** — once the
  day's slot is used the run stops before cutting more video and keeps the
  remaining jobs pending for tomorrow
- the teenage-voice version is generated and uploaded right after the main
  upload, under its **own 1-per-day budget**; when that slot is gone the
  teenage work is deferred (the MP4 stays on disk) while main uploads continue
- source comments follow the same pattern but are **off unless**
  `NAAT_SOURCE_COMMENT=on`: posted right after the upload, and any `done` job
  whose comment is still `pending` is retried on the next run (the daily budget
  keeps the channel under 3 link comments per day)


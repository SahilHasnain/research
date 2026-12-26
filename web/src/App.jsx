import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const SHORTS_KEY = "naat-shorts-progress-v1";
const AUDIO_KEY = "naat-audio-progress-v1";

function loadStore(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "{}");
  } catch {
    return {};
  }
}

function fmtTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

function channelLabel(channel) {
  return channel === "main" ? "NO EXPLANATION" : "TEENAGE VOICE";
}

const DOC_STATUS_LABEL = {
  queued: "Queued",
  building: "Building…",
  done: "Ready",
  uploaded: "Uploaded",
  failed: "Failed",
};

const DOC_STATUS_FILTERS = [
  ["available", "Not uploaded"],
  ["all", "Any status"],
  ...Object.entries(DOC_STATUS_LABEL),
];

const CUSTOM_KEY_RE = /^.+:custom-\d+$/;
const isCustomKey = (id) => CUSTOM_KEY_RE.test(String(id || ""));

function fmtBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseClock(text) {
  const raw = String(text ?? "").trim();
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(raw)) return null;
  const parts = raw.split(":").map(Number);
  if (parts.some((part, i) => i > 0 && part > 59)) return null;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

export default function App() {
  const [library, setLibrary] = useState({ shorts: [], audio: [], video: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [mode, setMode] = useState("shorts");
  const [channel, setChannel] = useState("all");
  const [status, setStatus] = useState("all");
  const [query, setQuery] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Shorts state
  const [activeId, setActiveId] = useState(null);
  const [shortProgress, setShortProgress] = useState(() => loadStore(SHORTS_KEY));
  const [shortsMuted, setShortsMuted] = useState(true);
  const [videoMuted, setVideoMuted] = useState(false);

  // Audio state
  const [audioIndex, setAudioIndex] = useState(0);
  const [videoIndex, setVideoIndex] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [volume, setVolume] = useState(0.9);
  const [audioMuted, setAudioMuted] = useState(false);
  const [audioProgress, setAudioProgress] = useState(() => loadStore(AUDIO_KEY));
  const [clipOpen, setClipOpen] = useState(false);
  const [clipSync, setClipSync] = useState(true);
  const [clipStart, setClipStart] = useState("0:00");
  const [clipEnd, setClipEnd] = useState("1:00");
  const [clipBusy, setClipBusy] = useState(false);
  const [clipNotice, setClipNotice] = useState(null);
  const [clipError, setClipError] = useState(null);
  const [clipJobs, setClipJobs] = useState([]);
  const [docs, setDocs] = useState({ documents: [], naats: [], counts: {} });
  const [docNaat, setDocNaat] = useState("all");
  const [docStatus, setDocStatus] = useState("available");
  const [docChannel, setDocChannel] = useState("main");
  const [docQuery, setDocQuery] = useState("");
  const [docNotice, setDocNotice] = useState(null);
  const [rankDrafts, setRankDrafts] = useState({});
  const [groupRankDrafts, setGroupRankDrafts] = useState({});
  const [groupRankBusy, setGroupRankBusy] = useState(null);
  const [rankBusy, setRankBusy] = useState(null);
  const [instagramTitleDrafts, setInstagramTitleDrafts] = useState({});
  const [instagramTitleBusy, setInstagramTitleBusy] = useState(null);
  const [igForceBusy, setIgForceBusy] = useState(null);
  const [igForceJobs, setIgForceJobs] = useState({});
  const [ytForceBusy, setYtForceBusy] = useState(null);
  const [ytForceJobs, setYtForceJobs] = useState({});
  const [uploadRankDrafts, setUploadRankDrafts] = useState({});
  const [syncUploadRank, setSyncUploadRank] = useState(false);
  const [instagramSettings, setInstagramSettings] = useState({ reelsPerDay: 12, minGapHours: 2 });
  const [instagramSettingsDraft, setInstagramSettingsDraft] = useState({ reelsPerDay: "12", minGapHours: "2" });
  const [instagramSettingsBusy, setInstagramSettingsBusy] = useState(false);
  const [instagramSettingsNotice, setInstagramSettingsNotice] = useState(null);
  const [youtubeAutoEnabled, setYoutubeAutoEnabled] = useState(false);
  const [youtubeAutoBusy, setYoutubeAutoBusy] = useState(false);
  const [youtubeAutoNotice, setYoutubeAutoNotice] = useState(null);
  const [modalDoc, setModalDoc] = useState(null);

  const shortProgressRef = useRef(shortProgress);
  const audioProgressRef = useRef(audioProgress);
  const lastShortSave = useRef(0);
  const lastAudioSave = useRef(0);
  const igForceSeenRef = useRef({});
  const ytForceSeenRef = useRef({});
  const videos = useRef({});
  const videoRef = useRef(null);
  const slides = useRef({});
  const feedRef = useRef(null);
  const searchRef = useRef(null);
  const audioRef = useRef(null);
  const seenDone = useRef(new Set());

  useEffect(() => {
    shortProgressRef.current = shortProgress;
  }, [shortProgress]);

  useEffect(() => {
    audioProgressRef.current = audioProgress;
  }, [audioProgress]);

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/library", { cache: "no-store" });
      if (!res.ok) throw new Error(`server returned ${res.status}`);
      const data = await res.json();
      const audio = data.audio || [];
      setLibrary({ shorts: data.shorts || [], audio, video: audio });
      if (data.customJobs) setClipJobs(data.customJobs);
      if (data.customDocs) setDocs(data.customDocs);
    } catch (err) {
      setError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/instagram-settings", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
        if (!cancelled) {
          const settings = { reelsPerDay: data.reelsPerDay, minGapHours: data.minGapHours };
          setInstagramSettings(settings);
          setInstagramSettingsDraft({
            reelsPerDay: String(settings.reelsPerDay),
            minGapHours: String(settings.minGapHours),
          });
        }
      })
      .catch((err) => {
        if (!cancelled) setInstagramSettingsNotice(err.message);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/youtube-auto", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
        if (!cancelled) setYoutubeAutoEnabled(data.enabled === true);
      })
      .catch((err) => {
        if (!cancelled) setYoutubeAutoNotice(err.message);
      });
    return () => { cancelled = true; };
  }, []);

  const updateYoutubeAuto = useCallback(async (enabled) => {
    setYoutubeAutoBusy(true);
    setYoutubeAutoNotice(null);
    try {
      const res = await fetch("/api/youtube-auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
      setYoutubeAutoEnabled(data.enabled === true);
      setYoutubeAutoNotice(
        data.enabled
          ? "Automatic YouTube uploads enabled for the queue and scheduled publisher."
          : "Automatic YouTube uploads switched off. Explicit Force Upload remains available.",
      );
    } catch (err) {
      setYoutubeAutoNotice(err.message);
    } finally {
      setYoutubeAutoBusy(false);
    }
  }, []);

  const saveInstagramSettings = useCallback(async () => {
    const reelsPerDay = Number(instagramSettingsDraft.reelsPerDay);
    const minGapHours = Number(instagramSettingsDraft.minGapHours);
    if (!Number.isInteger(reelsPerDay) || reelsPerDay < 0 || reelsPerDay > 100) {
      setInstagramSettingsNotice("Daily Reel cap must be a whole number from 0 to 100.");
      return;
    }
    if (!Number.isFinite(minGapHours) || minGapHours < 0 || minGapHours > 168) {
      setInstagramSettingsNotice("Minimum gap must be between 0 and 168 hours.");
      return;
    }
    setInstagramSettingsBusy(true);
    setInstagramSettingsNotice(null);
    try {
      const res = await fetch("/api/instagram-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reelsPerDay, minGapHours }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
      const settings = { reelsPerDay: data.reelsPerDay, minGapHours: data.minGapHours };
      setInstagramSettings(settings);
      setInstagramSettingsDraft({
        reelsPerDay: String(settings.reelsPerDay),
        minGapHours: String(settings.minGapHours),
      });
      setInstagramSettingsNotice("Instagram Reel limits saved. Auto/scheduled uploads use the new settings.");
    } catch (err) {
      setInstagramSettingsNotice(err.message);
    } finally {
      setInstagramSettingsBusy(false);
    }
  }, [instagramSettingsDraft]);

  const loadClipJobs = useCallback(
    async (announce = false) => {
      try {
        const res = await fetch("/api/custom-shorts", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        const jobs = data.jobs || [];
        setClipJobs(jobs);
        if (announce) {
          let fresh = false;
          for (const job of jobs) {
            if (job.status === "done" && !seenDone.current.has(job.id)) {
              seenDone.current.add(job.id);
              fresh = true;
            }
          }
          if (fresh) refresh(true);
        }
      } catch {
        /* keep the last known state */
      }
    },
    [refresh],
  );

  useEffect(() => {
    loadClipJobs(true);
  }, [loadClipJobs]);

  useEffect(() => {
    if (!clipJobs.some((job) => job.status === "queued" || job.status === "building")) return;
    const timer = setInterval(() => loadClipJobs(true), 1000);
    return () => clearInterval(timer);
  }, [clipJobs, loadClipJobs]);

  // The global customs view refreshes while any build is in flight.
  const hasPendingBuilds = clipJobs.some(
    (job) => job.status === "queued" || job.status === "building",
  );
  useEffect(() => {
    if (!["customs", "audio", "video"].includes(mode)) return;
    let cancelled = false;
    const loadDocs = async () => {
      try {
        const res = await fetch("/api/custom-documents", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setDocs(data);
      } catch {
        /* keep the last known state */
      }
    };
    loadDocs();
    const timer = setInterval(loadDocs, hasPendingBuilds ? 1000 : 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [mode, hasPendingBuilds]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (library[mode] || []).filter((item) => {
      if (channel !== "all" && item.channel !== channel) return false;
      if (status === "uploaded" && !item.uploaded) return false;
      if (status === "pending" && item.uploaded) return false;
      if (!needle) return true;
      return [item.title, item.label, item.jobId, item.file, item.youtubeUrl || ""]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [library, mode, channel, status, query]);

  // Customs mode works from its own document set, not from the shorts/audio list.
  const filteredDocs = useMemo(() => {
    const needle = docQuery.trim().toLowerCase();
    return (docs.documents || []).filter((doc) => {
      if (docNaat !== "all" && doc.jobId !== docNaat) return false;
      const uploaded = Boolean(
        doc.youtubeUploaded || doc.instagramUploaded || doc.status === "uploaded",
      );
      if (docStatus === "available" && uploaded) return false;
      if (docStatus === "uploaded" && !uploaded) return false;
      if (!["all", "available", "uploaded"].includes(docStatus) && doc.status !== docStatus) {
        return false;
      }
      if (docChannel !== "all" && doc.channel !== docChannel) return false;
      if (!needle) return true;
      return [doc.naat, doc.range, doc.channel, doc.file, doc.error || ""]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [docs.documents, docNaat, docStatus, docQuery, docChannel]);

  const groupedDocs = useMemo(() => {
    const groups = new Map();
    for (const doc of filteredDocs) {
      const group = groups.get(doc.jobId) || { id: doc.jobId, title: doc.naat, items: [] };
      group.items.push(doc);
      groups.set(doc.jobId, group);
    }
    return [...groups.values()].sort((a, b) => a.title.localeCompare(b.title));
  }, [filteredDocs]);

  const activeIndex = filtered.findIndex((item) => item.id === activeId);
  const currentTrack = filtered[audioIndex] || filtered[0] || null;
  const currentVideo = filtered[videoIndex] || filtered[0] || null;
  const clipSource = mode === "video" ? currentVideo : currentTrack;
  const clipDuration = mode === "video" ? videoDuration : duration;

  useEffect(() => {
    if (!filtered.length) {
      if (mode === "shorts") setActiveId(null);
      return;
    }
    if (mode === "shorts" && !filtered.some((item) => item.id === activeId)) {
      setActiveId(filtered[0].id);
    }
    if (mode === "audio" && (audioIndex < 0 || audioIndex >= filtered.length)) {
      setAudioIndex(0);
    }
    if (mode === "video" && (videoIndex < 0 || videoIndex >= filtered.length)) {
      setVideoIndex(0);
    }
  }, [filtered, activeId, audioIndex, videoIndex, mode]);

  const go = useCallback(
    (delta) => {
      if (!filtered.length) return;
      if (mode === "audio") {
        const from = Math.max(0, Math.min(filtered.length - 1, audioIndex));
        const next = Math.max(0, Math.min(filtered.length - 1, from + delta));
        setAudioIndex(next);
        setDuration(0);
        setPosition(audioProgressRef.current[filtered[next].id]?.position || 0);
        setAudioPlaying(true);
        return;
      }
      if (mode === "video") {
        const from = Math.max(0, Math.min(filtered.length - 1, videoIndex));
        const next = Math.max(0, Math.min(filtered.length - 1, from + delta));
        setVideoIndex(next);
        return;
      }
      const from = activeIndex < 0 ? 0 : activeIndex;
      const next = Math.max(0, Math.min(filtered.length - 1, from + delta));
      slides.current[filtered[next].id]?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [filtered, activeIndex, audioIndex, videoIndex, mode],
  );

  // Only the Short in view plays.
  useEffect(() => {
    if (mode !== "shorts") return;
    const root = feedRef.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        let best = null;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (!best || entry.intersectionRatio > best.intersectionRatio) best = entry;
        }
        if (best) setActiveId(best.target.dataset.id);
      },
      { root, threshold: [0.3, 0.6, 0.9] },
    );
    Object.values(slides.current).forEach((el) => el && observer.observe(el));
    return () => observer.disconnect();
  }, [filtered, mode]);

  useEffect(() => {
    for (const [id, video] of Object.entries(videos.current)) {
      if (!video) continue;
      video.muted = shortsMuted;
      if (mode === "shorts" && id === activeId) video.play().catch(() => {});
      else video.pause();
    }
  }, [activeId, shortsMuted, filtered, mode]);

  const onShortTime = useCallback(
    (id, event) => {
      if (id !== activeId) return;
      const video = event.currentTarget;
      const rec = {
        position: video.currentTime,
        duration: video.duration || 0,
        pct: video.duration ? Math.round((video.currentTime / video.duration) * 1000) / 10 : 0,
        at: Date.now(),
      };
      shortProgressRef.current = { ...shortProgressRef.current, [id]: rec };
      setShortProgress(shortProgressRef.current);
      if (Date.now() - lastShortSave.current > 1500) {
        localStorage.setItem(SHORTS_KEY, JSON.stringify(shortProgressRef.current));
        lastShortSave.current = Date.now();
      }
    },
    [activeId],
  );

  const onShortMeta = useCallback((id, event) => {
    const video = event.currentTarget;
    const saved = shortProgressRef.current[id];
    if (saved?.position > 1 && saved.position < video.duration - 2) {
      try {
        video.currentTime = saved.position;
      } catch {
        /* ignore */
      }
    }
  }, []);

  const toggleShortPlay = useCallback(() => {
    const video = videos.current[activeId];
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }, [activeId]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      const exit = document.exitFullscreen?.();
      exit?.catch?.(() => {});
      return;
    }
    const el = slides.current[activeId]?.querySelector(".player");
    if (!el) return;
    const request = el.requestFullscreen?.();
    request?.catch?.(() => {});
  }, [activeId]);

  // Audio playback helpers
  const toggleAudioPlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => setAudioPlaying(false));
    else audio.pause();
  }, []);

  const seekAudio = useCallback((delta) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.max(0, Math.min(audio.duration, audio.currentTime + delta));
    setPosition(audio.currentTime);
  }, []);

  const onAudioMeta = useCallback(
    (event) => {
      const audio = event.currentTarget;
      setDuration(audio.duration || 0);
      const id = currentTrack?.id;
      const saved = id ? audioProgressRef.current[id] : null;
      if (saved?.position > 1 && saved.position < audio.duration - 2) {
        try {
          audio.currentTime = saved.position;
          setPosition(saved.position);
        } catch {
          /* ignore */
        }
      }
      if (audioPlaying) audio.play().catch(() => {});
    },
    [audioPlaying, currentTrack],
  );

  const onAudioTime = useCallback(
    (event) => {
      const audio = event.currentTarget;
      setPosition(audio.currentTime);
      const id = currentTrack?.id;
      if (!id) return;
      const rec = {
        position: audio.currentTime,
        duration: audio.duration || 0,
        pct: audio.duration ? Math.round((audio.currentTime / audio.duration) * 1000) / 10 : 0,
        at: Date.now(),
      };
      audioProgressRef.current = { ...audioProgressRef.current, [id]: rec };
      setAudioProgress(audioProgressRef.current);
      if (Date.now() - lastAudioSave.current > 1500) {
        localStorage.setItem(AUDIO_KEY, JSON.stringify(audioProgressRef.current));
        lastAudioSave.current = Date.now();
      }
    },
    [currentTrack],
  );

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.muted = audioMuted;
  }, [volume, audioMuted, audioIndex, mode]);

  const playVideo = useCallback(() => {
    const player = videoRef.current;
    if (!player) return;
    player.play().catch(() => {});
  }, []);

  const toggleVideoPlay = useCallback(() => {
    const player = videoRef.current;
    if (!player) return;
    if (player.paused) playVideo();
    else player.pause();
  }, [playVideo]);

  // One click on the picture starts playback; clicks in the native control
  // strip are left to the browser so they keep their own behaviour.
  const playVideoFromClick = useCallback(
    (event) => {
      const video = event.currentTarget;
      if (event.button !== 0 || !video.paused) return;
      const rect = video.getBoundingClientRect();
      const controlsHeight = Math.min(72, rect.height / 4);
      if (event.clientY >= rect.bottom - controlsHeight) return;
      playVideo();
    },
    [playVideo],
  );

  const seekVideo = useCallback((delta) => {
    const player = videoRef.current;
    if (!player || !Number.isFinite(player.duration)) return;
    player.currentTime = Math.max(0, Math.min(player.duration, player.currentTime + delta));
  }, []);

  const toggleVideoFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      const exit = document.exitFullscreen?.();
      exit?.catch?.(() => {});
      return;
    }
    const request = videoRef.current?.requestFullscreen?.();
    request?.catch?.(() => {});
  }, []);

  // Each track gets its own sensible starting range: the playhead for 60s,
  // pulled back if that would run past the end of the recording.
  useEffect(() => {
    if (!currentTrack) return;
    const saved = audioProgressRef.current[currentTrack.id];
    const total = duration > 0 ? duration : saved?.duration || 0;
    const from = Math.max(0, Math.min(Math.floor(position), Math.max(0, Math.floor(total) - 60)));
    const to = total > 0 ? Math.min(Math.floor(total), from + 60) : from + 60;
    setClipStart(fmtTime(from));
    setClipEnd(fmtTime(Math.max(from + 2, to)));
    setClipNotice(null);
    setClipError(null);
    // Re-prefill only when the selected track changes, never while it plays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id]);

  // Video mode has native controls, so seed the same clip form from the start
  // (or the current playhead once metadata is available).
  useEffect(() => {
    if (!currentVideo) return;
    const from = Math.floor(videoRef.current?.currentTime || 0);
    const total = videoDuration || 0;
    const to = total > 0 ? Math.min(Math.floor(total), from + 60) : from + 60;
    setClipStart(fmtTime(from));
    setClipEnd(fmtTime(Math.max(from + 2, to)));
    setClipNotice(null);
    setClipError(null);
    // Re-prefill only when the selected video or its duration changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentVideo?.id, videoDuration]);

  const clipFromHere = useCallback(() => {
    const player = mode === "video" ? videoRef.current : audioRef.current;
    const time = player?.currentTime;
    if (!Number.isFinite(time)) return;
    const from = Math.floor(time);
    const to = clipDuration > 0 ? Math.min(Math.floor(clipDuration), from + 60) : from + 60;
    setClipStart(fmtTime(from));
    setClipEnd(fmtTime(Math.max(from + 2, to)));
    setClipNotice(null);
    setClipError(null);
  }, [mode, clipDuration]);

  const submitClip = useCallback(
    async (event) => {
      event.preventDefault();
      setClipError(null);
      setClipNotice(null);
      const track = clipSource;
      if (!track) return;

      const from = parseClock(clipStart);
      const to = parseClock(clipEnd);
      if (from === null || to === null) {
        setClipError("Enter times like 0:30 and 1:30.");
        return;
      }
      const span = to - from;
      if (from < 0 || span < 2) {
        setClipError("A Short must be at least 2 seconds long.");
        return;
      }
      if (span > 180) {
        setClipError("A Short must be 3 minutes or shorter.");
        return;
      }
      if (clipDuration > 0 && to > clipDuration + 0.5) {
        setClipError(
          `This ${mode === "video" ? "video" : "track"} ends at ${fmtTime(clipDuration)}.`,
        );
        return;
      }

      setClipBusy(true);
      try {
        const res = await fetch("/api/custom-short", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jobId: track.jobId,
            channel: track.channel,
            start: from,
            end: to,
            syncOtherChannel: clipSync,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
        // Older servers return raw internal jobs; normalise both shapes.
        const queued = (data.jobs || [data.job]).map((job) => ({
          ...job,
          jobId: job.jobId ?? job.plan?.jobId,
          channel: job.channel ?? job.plan?.channel,
          range: job.range ?? job.plan?.range,
          seconds: job.seconds ?? job.plan?.seconds,
          short: job.short ?? null,
          duplicate: Boolean(job.duplicate),
        }));
        setClipJobs((jobs) => [...queued, ...jobs.filter((job) => !queued.some((q) => q.id === job.id))]);
        const skipped = data.skipped?.length
          ? ` · ${data.skipped.map((item) => item.channel).join(", ")} skipped (no local video)`
          : "";
        setClipNotice(
          `${queued.some((job) => job.duplicate) ? "Already queued" : "Queued"} ${queued.map((job) => job.range).join(" + ")} — building in the background.${skipped}`,
        );
        const nextEnd = clipDuration > 0 ? Math.min(clipDuration, to + span) : to + span;
        if (nextEnd - to >= 2) {
          setClipStart(fmtTime(to));
          setClipEnd(fmtTime(nextEnd));
        }
      } catch (err) {
        setClipError(err.message);
      } finally {
        setClipBusy(false);
      }
    },
    [clipSource, clipStart, clipEnd, clipDuration, clipSync, mode],
  );

  const viewShort = useCallback(
    (id) => {
      refresh(true);
      setStatus("all");
      setQuery("");
      setMode("shorts");
      if (id) setActiveId(id);
    },
    [refresh],
  );

  const renderYoutubeUploadControls = (item) => {
    if (!item?.jobId) return null;
    const channel = item.channel === "teenage" ? "teenage" : "main";
    const key = `${item.jobId}:both`;
    const uploadJob = ytForceJobs[key];
    const busy = ytForceBusy === key || uploadJob?.state === "running";
    const rankValue = uploadRankDrafts[key] ?? (item.uploadRank ?? "");
    return (
      <div className="youtube-upload-controls">
        <div className="youtube-rank-control">
          <label>
            <span>{channel === "main" ? "No-explanation upload rank" : "Teenage-voice upload rank"}</span>
            <input
              type="number"
              min="1"
              max="9999"
              placeholder="Rank"
              value={rankValue}
              disabled={Boolean(item.uploaded)}
              onChange={(event) =>
                setUploadRankDrafts((drafts) => ({ ...drafts, [key]: event.target.value }))
              }
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  saveYoutubeUploadRank(item, event.currentTarget.value);
                }
              }}
              aria-label={`Full video YouTube upload rank for ${item.title}`}
              title="Prioritize this variant in automatic uploads to the Teenage Voice channel (1 = highest)"
            />
          </label>
          <button
            type="button"
            disabled={Boolean(item.uploaded) || rankBusy === key}
            onClick={() => saveYoutubeUploadRank(item, rankValue)}
            title="Save full-video upload priority"
          >
            {rankBusy === key ? "…" : "Set rank"}
          </button>
          <label className="upload-rank-sync" title="Apply rank to both variants going to the Teenage Voice channel">
            <input
              type="checkbox"
              checked={syncUploadRank}
              onChange={(event) => setSyncUploadRank(event.target.checked)}
            />
            <span>Sync both variants</span>
          </label>
        </div>
        <div className="youtube-force-control">
          <button
            type="button"
            className="force-yt"
            disabled={busy}
            onClick={() => forceYoutubeUpload(item)}
            title="Force both video variants to the Teenage Voice channel now (bypasses daily cap and alternate-day gate); failed attempts can be retried"
          >
            {busy
              ? "Uploading…"
              : uploadJob?.state === "error" || uploadJob?.state === "failed"
                ? "Retry both ↻"
                : "Force Upload both to Teenage Voice ↗"}
          </button>
          {uploadJob && (
              <span className={`youtube-force-status ${uploadJob.state}`}>
                Both variants · Teenage Voice: {uploadJob.state === "running"
                  ? "Uploading"
                    : uploadJob.state === "done"
                    ? "Uploaded"
                    : `Failed${uploadJob.error ? `: ${uploadJob.error}` : ""}`}
              </span>
          )}
        </div>
      </div>
    );
  };

  const renderClipPanel = (source) => {
    if (!source) return null;
    const kind = mode === "video" ? "video" : "track";
    const relatedDocs = (docs.documents || [])
      .filter((doc) => doc.jobId === source.jobId)
      .sort((a, b) => {
        const rankA = Number.isFinite(Number(a.shortRank)) ? Number(a.shortRank) : 1e9;
        const rankB = Number.isFinite(Number(b.shortRank)) ? Number(b.shortRank) : 1e9;
        if (rankA !== rankB) return rankA - rankB;
        return String(a.range || "").localeCompare(String(b.range || ""));
      });
    return (
      <div className="clip-panel">
        <button
          className={`clip-toggle${clipOpen ? " on" : ""}`}
          onClick={() => setClipOpen((value) => !value)}
          title="Queue a custom Short from this source"
        >
          ✂ Make Short
          {clipJobs.length > 0 && <em className="clip-badge">{clipJobs.length}</em>}
          <span>{clipOpen ? "−" : "+"}</span>
        </button>

        {clipOpen && (
          <form className="clip-form" onSubmit={submitClip}>
            <div className="clip-hint">
              Cut a 9:16 Short from this {channelLabel(source.channel)} {kind}.{" "}
              <button type="button" className="clip-now" onClick={clipFromHere}>
                Start at playhead
              </button>
            </div>
            <div className="clip-row">
              <label>
                <span>Start</span>
                <input
                  value={clipStart}
                  onChange={(event) => setClipStart(event.target.value)}
                  placeholder="0:00"
                  inputMode="numeric"
                  spellCheck="false"
                />
              </label>
              <label>
                <span>End</span>
                <input
                  value={clipEnd}
                  onChange={(event) => setClipEnd(event.target.value)}
                  placeholder="1:00"
                  inputMode="numeric"
                  spellCheck="false"
                />
              </label>
              <button className="clip-submit" type="submit" disabled={clipBusy}>
                {clipBusy ? "Queuing…" : "Queue Short"}
              </button>
            </div>
            <label className="clip-sync">
              <input
                type="checkbox"
                checked={clipSync}
                onChange={(event) => setClipSync(event.target.checked)}
              />
              <span>Also queue on the other channel</span>
            </label>
            <div className="clip-note">
              Local only — no upload · 2–180 s · branded strip · sync on by default
            </div>
            {clipNotice && <div className="clip-queued">{clipNotice}</div>}
            {clipError && <div className="clip-error">{clipError}</div>}
            {clipJobs.length > 0 && (
              <div className="clip-queue">
                <div className="clip-queue-head">Short queue · {clipJobs.length}</div>
                {clipJobs.map((job) => (
                  <div className="clip-job" key={job.id}>
                    <span className="clip-job-range">{job.range}</span>
                    <span className={`clip-job-status ${job.status}`}>
                      {job.status === "queued"
                        ? "Queued"
                        : job.status === "building"
                          ? "Building…"
                          : job.status === "done"
                            ? "Ready"
                            : "Failed"}
                    </span>
                    {job.status === "done" && (
                      <button type="button" onClick={() => viewShort(job.short?.id)}>
                        View →
                      </button>
                    )}
                    {job.status === "failed" && (
                      <span className="clip-job-error" title={job.error || "Build failed"}>
                        !
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {relatedDocs.length > 0 && (
              <div className="clip-queue clip-related">
                <div className="clip-queue-head">Custom shorts · {relatedDocs.length}</div>
                {relatedDocs.map((doc) => {
                  const uploaded = Boolean(
                    doc.youtubeUploaded || doc.instagramUploaded || doc.status === "uploaded",
                  );
                  const canEditRank =
                    isCustomKey(doc.id) &&
                    !doc.youtubeUploaded &&
                    !doc.instagramUploaded &&
                    doc.status !== "uploaded" &&
                    ["queued", "building", "done", "failed"].includes(doc.status);
                  return (
                    <div className="clip-job clip-doc" key={doc.id}>
                      <span className="clip-job-range" title={doc.naat}>
                        {doc.range || doc.label || "Short"}
                      </span>
                      <span className={`clip-job-status ${doc.status}`}>
                        {uploaded ? "Uploaded" : doc.status}
                      </span>
                      {doc.shortRank != null && <span className="clip-doc-rank">#{doc.shortRank}</span>}
                      {canEditRank && (
                        <div className="doc-rank clip-doc-rank-edit">
                          <input
                            className="doc-rank-input"
                            type="number"
                            min="1"
                            max="9999"
                            placeholder="Rank"
                            value={rankDrafts[doc.id] ?? (doc.shortRank ?? "")}
                            onChange={(event) =>
                              setRankDrafts((drafts) => ({
                                ...drafts,
                                [doc.id]: event.target.value,
                              }))
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                saveShortRank(doc, event.currentTarget.value);
                              }
                            }}
                            title="Set upload rank (1 is highest). Blank/0 clears."
                            aria-label={`Rank for ${doc.range || doc.id}`}
                          />
                          <button
                            type="button"
                            className="doc-rank-set"
                            disabled={rankBusy === doc.id}
                            onClick={() => saveShortRank(doc, rankDrafts[doc.id] ?? (doc.shortRank ?? ""))}
                          >
                            {rankBusy === doc.id ? "…" : "Set"}
                          </button>
                        </div>
                      )}
                      {doc.youtubeUrl && (
                        <a href={doc.youtubeUrl} target="_blank" rel="noreferrer" className="clip-doc-link">
                          YT ↗
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </form>
        )}
      </div>
    );
  };

  const openAudioFor = useCallback(
    (doc) => {
      const tracks = library.audio || [];
      const target =
        tracks.find((t) => t.jobId === doc.jobId && t.channel === doc.channel) ||
        tracks.find((t) => t.jobId === doc.jobId);
      setChannel("all");
      setStatus("all");
      setQuery("");
      setFiltersOpen(false);
      setMode("audio");
      if (target) {
        const index = tracks.findIndex((t) => t.id === target.id);
        if (index >= 0) setAudioIndex(index);
      }
    },
    [library.audio],
  );

  const saveShortRank = useCallback(
    async (doc, value) => {
      const text = String(value ?? "").trim();
      setRankBusy(doc.id);
      setDocNotice(null);
      try {
        const rank = text === "" || text === "0" ? null : Number(text);
        if (rank !== null && (!Number.isInteger(rank) || rank < 1 || rank > 9999)) {
          throw new Error("Rank must be a whole number from 1 to 9999, or blank to reset.");
        }
        const res = await fetch("/api/short-rank", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: doc.id, rank }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
        setRankDrafts((drafts) => {
          const next = { ...drafts };
          delete next[doc.id];
          return next;
        });
        setDocNotice(
          rank === null
            ? `${doc.range || "This Short"} rank reset.`
            : `${doc.range || "This Short"} rank set to ${rank} (1 is highest).`,
        );
        await refresh(true);
      } catch (err) {
        setDocNotice(err.message);
      } finally {
        setRankBusy(null);
      }
    },
    [refresh],
  );

  const saveInstagramTitle = useCallback(async (doc, value) => {
    const title = String(value ?? "").replace(/\s+/g, " ").trim();
    if (title.length > 160) {
      setDocNotice("Instagram title must be 160 characters or fewer.");
      return;
    }
    setInstagramTitleBusy(doc.id);
    setDocNotice(null);
    try {
      const res = await fetch("/api/instagram-title", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: doc.id, title }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
      setInstagramTitleDrafts((drafts) => {
        const next = { ...drafts };
        delete next[doc.id];
        return next;
      });
      setDocNotice(
        data.title
          ? `Instagram title saved: [No Explanation] ${data.title}`
          : "Instagram title cleared; the naat title will be used.",
      );
      await refresh(true);
    } catch (err) {
      setDocNotice(err.message);
    } finally {
      setInstagramTitleBusy(null);
    }
  }, [refresh]);

  const saveGroupRank = useCallback(
    async (group, value) => {
      const text = String(value ?? "").trim();
      setGroupRankBusy(group.id);
      setDocNotice(null);
      try {
        const startRank = Number(text);
        if (!Number.isInteger(startRank) || startRank < 1 || startRank > 9999) {
          throw new Error("Rank must be a whole number from 1 to 9999.");
        }
        const keys = group.items
          .filter(
            (doc) =>
              isCustomKey(doc.id) &&
              !doc.youtubeUploaded &&
              !doc.instagramUploaded &&
              doc.status !== "uploaded" &&
              ["queued", "building", "done", "failed"].includes(doc.status),
          )
          .map((doc) => doc.id);
        if (!keys.length) {
          throw new Error("No editable (not uploaded) clips in this group.");
        }
        if (startRank + keys.length - 1 > 9999) {
          throw new Error("Rank range must stay within 1 to 9999.");
        }
        const res = await fetch("/api/short-rank-group", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keys, rank: startRank }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
        setGroupRankDrafts((drafts) => {
          const next = { ...drafts };
          delete next[group.id];
          return next;
        });
        setDocNotice(
          `${group.title}: ranks ${data.startRank}–${data.endRank} applied to ${data.count} clip${data.count === 1 ? "" : "s"}.`,
        );
        await refresh(true);
      } catch (err) {
        setDocNotice(err.message);
      } finally {
        setGroupRankBusy(null);
      }
    },
    [refresh],
  );

  const forceInstagram = useCallback(async (doc) => {
    setIgForceBusy(doc.id);
    setDocNotice(null);
    try {
      const res = await fetch("/api/instagram-force", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: doc.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
      setIgForceJobs((jobs) => ({ ...jobs, [doc.id]: data.job }));
      setDocNotice(`Instagram upload started for ${doc.range || doc.id}.`);
    } catch (err) {
      setDocNotice(err.message);
    } finally {
      setIgForceBusy(null);
    }
  }, []);

  useEffect(() => {
    if (!Object.values(igForceJobs).some((job) => job.state === "running")) return undefined;
    const poll = async () => {
      try {
        const res = await fetch("/api/instagram-force", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        setIgForceJobs(Object.fromEntries((data.jobs || []).map((job) => [job.key, job])));
      } catch {
        /* keep the last known state */
      }
    };
    const timer = setInterval(poll, 2000);
    return () => clearInterval(timer);
  }, [igForceJobs]);

  useEffect(() => {
    for (const [key, job] of Object.entries(igForceJobs)) {
      const previous = igForceSeenRef.current[key];
      if (job.state === previous?.state) continue;
      if (job.state === "done") setDocNotice(`Instagram upload finished for ${key}.`);
      if (job.state === "failed") {
        setDocNotice(
          `Instagram upload failed for ${key}: ${job.error || `exit ${job.exitCode}`}.`,
        );
      }
    }
    igForceSeenRef.current = igForceJobs;
  }, [igForceJobs]);

  const forceYoutubeUpload = useCallback(async (item) => {
    const jobId = String(item?.jobId || "").trim();
    if (!jobId) return;
    const busyKey = `${jobId}:both`;
    setYtForceBusy(busyKey);
    setDocNotice(null);
    try {
        const res = await fetch("/api/youtube-force", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: jobId, variant: "both" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
        setYtForceJobs((jobs) => ({ ...jobs, [busyKey]: data.job }));
        setDocNotice(`Both variants started for ${item.title || jobId} → Teenage Voice.`);
    } catch (err) {
      setDocNotice(err.message);
    } finally {
      setYtForceBusy(null);
    }
  }, []);

  const saveYoutubeUploadRank = useCallback(async (item, value) => {
    const id = String(item?.jobId || "").trim();
    const channel = item?.channel === "teenage" ? "teenage" : "main";
    const text = String(value ?? "").trim();
    const rank = text === "" || text === "0" ? null : Number(text);
    if (!id) return;
    if (rank !== null && (!Number.isInteger(rank) || rank < 1 || rank > 9999)) {
      setDocNotice("Rank must be a whole number from 1 to 9999, or blank/0 to reset.");
      return;
    }
    const key = `${id}:${channel}`;
    setRankBusy(key);
    setDocNotice(null);
    try {
      const res = await fetch("/api/youtube-upload-rank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, channel, rank, syncOther: syncUploadRank }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `server returned ${res.status}`);
      setUploadRankDrafts((drafts) => {
        const next = { ...drafts };
        delete next[key];
        return next;
      });
      setDocNotice(
        rank === null
          ? `Upload rank reset for ${id}${syncUploadRank ? " on both channels" : ` (${channel})`}.`
          : `Upload rank ${rank} set for ${id}${syncUploadRank ? " on both channels" : ` (${channel})`}.`,
      );
      await refresh(true);
    } catch (err) {
      setDocNotice(err.message);
    } finally {
      setRankBusy(null);
    }
  }, [refresh, syncUploadRank]);

  useEffect(() => {
    if (!Object.values(ytForceJobs).some((job) => job.state === "running")) return undefined;
    const poll = async () => {
      try {
        const res = await fetch("/api/youtube-force", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        setYtForceJobs(Object.fromEntries((data.jobs || []).map((job) => [job.key, job])));
      } catch {
        /* keep the last known state */
      }
    };
    const timer = setInterval(poll, 2000);
    return () => clearInterval(timer);
  }, [ytForceJobs]);

  useEffect(() => {
    for (const [key, job] of Object.entries(ytForceJobs)) {
      const previous = ytForceSeenRef.current[key];
      if (job.state === previous?.state) continue;
      if (job.state === "done") {
        setDocNotice(`YouTube upload finished for ${key}.`);
        refresh(true);
      }
      if (job.state === "error" || job.state === "failed") {
        setDocNotice(`YouTube upload failed for ${key}: ${job.error || `exit ${job.exitCode}`}.`);
      }
    }
    ytForceSeenRef.current = ytForceJobs;
  }, [ytForceJobs, refresh]);

  const openShortModal = useCallback((doc) => {
    setDocNotice(null);
    setModalDoc(doc);
  }, []);

  const cycleNaat = useCallback(
    (delta) => {
      const options = [{ id: "all", title: "All naats" }, ...(docs.naats || [])];
      if (options.length < 2) return;
      const index = options.findIndex((n) => n.id === docNaat);
      const next = (Math.max(0, index) + delta + options.length) % options.length;
      setDocNaat(options[next].id);
    },
    [docs.naats, docNaat],
  );

  const isMuted = mode === "audio" ? audioMuted : mode === "video" ? videoMuted : shortsMuted;
  const toggleMute = useCallback(() => {
    if (mode === "audio") setAudioMuted((value) => !value);
    else if (mode === "video") setVideoMuted((value) => !value);
    else setShortsMuted((value) => !value);
  }, [mode]);

  useEffect(() => {
    if (filtersOpen) searchRef.current?.focus();
  }, [filtersOpen]);

  useEffect(() => {
    const onKey = (event) => {
      if (modalDoc) {
        if (event.key === "Escape") {
          event.preventDefault();
          setModalDoc(null);
        }
        return;
      }
      const tag = event.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        if (event.key === "Escape") setFiltersOpen(false);
        return;
      }
      const key = event.key.toLowerCase();

      if (key === "t" && mode !== "customs") {
        event.preventDefault();
        setChannel((value) => (value === "teenage" ? "main" : "teenage"));
        return;
      }

      if (mode === "video") {
        if (key === "j") {
          event.preventDefault();
          seekVideo(-10);
        } else if (key === "l") {
          event.preventDefault();
          seekVideo(10);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          seekVideo(-5);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          seekVideo(5);
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          go(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          go(-1);
        } else if (event.key === " " || key === "k") {
          event.preventDefault();
          toggleVideoPlay();
        } else if (key === "m") {
          toggleMute();
        } else if (key === "f") {
          event.preventDefault();
          toggleVideoFullscreen();
        } else if (event.key === "/") {
          event.preventDefault();
          setFiltersOpen(true);
        } else if (event.key === "Escape") {
          setFiltersOpen(false);
        }
        return;
      }

      if (mode === "audio") {
        if (key === "j") {
          event.preventDefault();
          seekAudio(-10);
        } else if (key === "l") {
          event.preventDefault();
          seekAudio(10);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          setVolume((value) => Math.min(1, Math.round((value + 0.05) * 100) / 100));
          setAudioMuted(false);
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          setVolume((value) => Math.max(0, Math.round((value - 0.05) * 100) / 100));
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          go(-1);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          go(1);
        } else if (event.key === " ") {
          event.preventDefault();
          toggleAudioPlay();
        } else if (key === "m") {
          setAudioMuted((value) => !value);
        } else if (event.key === "/") {
          event.preventDefault();
          setFiltersOpen(true);
        } else if (event.key === "Escape") {
          setFiltersOpen(false);
        }
        return;
      }

      if (mode === "customs") {
        if (key === "t") {
          event.preventDefault();
          setDocChannel((value) => (value === "teenage" ? "main" : "teenage"));
        } else if (event.key === "ArrowDown" || key === "j") {
          event.preventDefault();
          cycleNaat(1);
        } else if (event.key === "ArrowUp" || key === "k") {
          event.preventDefault();
          cycleNaat(-1);
        } else if (event.key === "Enter") {
          event.preventDefault();
          const first = filteredDocs.find((doc) => doc.url);
          if (first) openShortModal(first);
        } else if (event.key === "/") {
          event.preventDefault();
          setFiltersOpen(true);
        } else if (event.key === "Escape") {
          setFiltersOpen(false);
          setDocNaat("all");
          setDocStatus("available");
          setDocChannel("main");
          setDocQuery("");
        }
        return;
      }

      if (event.key === "ArrowDown" || key === "j") {
        event.preventDefault();
        go(1);
      } else if (event.key === "ArrowUp" || key === "k") {
        event.preventDefault();
        go(-1);
      } else if (event.key === " ") {
        event.preventDefault();
        toggleShortPlay();
      } else if (key === "m") {
        setShortsMuted((value) => !value);
      } else if (key === "f") {
        toggleFullscreen();
      } else if (event.key === "/") {
        event.preventDefault();
        setFiltersOpen(true);
      } else if (event.key === "Escape") {
        setFiltersOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    go,
    toggleAudioPlay,
    toggleShortPlay,
    toggleVideoPlay,
    toggleVideoFullscreen,
    toggleFullscreen,
    toggleMute,
    seekAudio,
    seekVideo,
    mode,
    cycleNaat,
    filteredDocs,
    viewShort,
    openShortModal,
    modalDoc,
  ]);

  return (
    <div className="app">
      {error && <div className="error chrome">Cannot load library: {error}</div>}
      {loading && <div className="loading">Loading…</div>}

      <header className="hud chrome">
        <div className="hud-left">
          <span className="dot" />
          <div className="modes">
            <button
              className={mode === "shorts" ? "on" : ""}
              onClick={() => setMode("shorts")}
              title="Shorts"
            >
              Shorts
            </button>
            <button
              className={mode === "audio" ? "on" : ""}
              onClick={() => setMode("audio")}
              title="Audio"
            >
              Audio
            </button>
            <button
              className={mode === "video" ? "on" : ""}
              onClick={() => setMode("video")}
              title="Simple full-video player"
            >
              Videos
            </button>
            <button
              className={mode === "customs" ? "on" : ""}
              onClick={() => setMode("customs")}
              title="All custom Shorts"
            >
              Customs
            </button>
          </div>
          <span className="count">
            {mode === "customs"
              ? `${filteredDocs.length} / ${docs.documents?.length || 0}`
              : mode === "audio"
                ? `${filtered.length ? Math.min(audioIndex + 1, filtered.length) : 0} / ${filtered.length}`
                : mode === "video"
                  ? `${filtered.length ? Math.min(videoIndex + 1, filtered.length) : 0} / ${filtered.length}`
                  : `${filtered.length ? activeIndex + 1 : 0} / ${filtered.length}`}
          </span>
        </div>
        <div className="hud-right">
          <button
            className={`icon${filtersOpen ? " on" : ""}`}
            onClick={() => setFiltersOpen((value) => !value)}
            title="Filters ( / )"
          >
            ☰
          </button>
          {(mode === "shorts" || mode === "video") && (
            <button
              className="icon"
              onClick={() =>
                mode === "video" ? toggleVideoFullscreen() : toggleFullscreen()
              }
              title="Fullscreen (F)"
            >
              ⛶
            </button>
          )}
          <button className="icon" onClick={toggleMute} title="Mute (M)">
            {isMuted ? "🔇" : "🔊"}
          </button>
        </div>
      </header>

      {filtersOpen && (
        <div className="filter-panel chrome">
          <div className="panel-row">
            <span>Mode</span>
            <div className="seg">
              <button className={mode === "shorts" ? "on" : ""} onClick={() => setMode("shorts")}>
                Shorts
              </button>
              <button className={mode === "audio" ? "on" : ""} onClick={() => setMode("audio")}>
                Audio
              </button>
              <button className={mode === "video" ? "on" : ""} onClick={() => setMode("video")}>
                Videos
              </button>
              <button className={mode === "customs" ? "on" : ""} onClick={() => setMode("customs")}>
                Customs
              </button>
            </div>
          </div>
          <div className="panel-row">
            <span>Channel</span>
            <div className="seg">
              {(mode === "customs" ? ["main", "teenage"] : ["all", "main", "teenage"]).map(
                (value) => (
                  <button
                    key={value}
                    className={
                      (mode === "customs" ? docChannel : channel) === value ? "on" : ""
                    }
                    onClick={() =>
                      mode === "customs" ? setDocChannel(value) : setChannel(value)
                    }
                  >
                    {value === "all" ? "All" : value === "main" ? "No Explanation" : "Teenage Voice"}
                  </button>
                ),
              )}
            </div>
          </div>
          {mode !== "customs" && (
            <div className="panel-row">
              <span>Status</span>
              <div className="seg">
                {["all", "uploaded", "pending"].map((value) => (
                  <button key={value} className={status === value ? "on" : ""} onClick={() => setStatus(value)}>
                    {value === "all" ? "Any" : value === "uploaded" ? "Uploaded" : "Local"}
                  </button>
                ))}
              </div>
            </div>
          )}
          <input
            ref={searchRef}
            className="search"
            value={mode === "customs" ? docQuery : query}
            onChange={(event) =>
              mode === "customs" ? setDocQuery(event.target.value) : setQuery(event.target.value)
            }
            placeholder="Search…"
          />
          <section className="instagram-settings" aria-label="Instagram Reel upload limits">
            <div className="instagram-settings-title">Instagram Reel auto-upload limits</div>
            <div className="instagram-settings-fields">
              <label>
                <span>Daily cap</span>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  value={instagramSettingsDraft.reelsPerDay}
                  onChange={(event) => setInstagramSettingsDraft((current) => ({ ...current, reelsPerDay: event.target.value }))}
                  aria-label="Instagram Reels per day"
                  title="Set to 0 to pause automatic Reel uploads"
                />
                <small>Reels/day</small>
              </label>
              <label>
                <span>Minimum gap</span>
                <input
                  type="number"
                  min="0"
                  max="168"
                  step="0.5"
                  value={instagramSettingsDraft.minGapHours}
                  onChange={(event) => setInstagramSettingsDraft((current) => ({ ...current, minGapHours: event.target.value }))}
                  aria-label="Minimum hours between Instagram Reels"
                  title="Set the minimum time between automatic Reel uploads"
                />
                <small>hours</small>
              </label>
              <button type="button" disabled={instagramSettingsBusy} onClick={saveInstagramSettings}>
                {instagramSettingsBusy ? "Saving…" : "Save limits"}
              </button>
            </div>
            <div className="instagram-settings-hint">
              Current: {instagramSettings.reelsPerDay}/day · {instagramSettings.minGapHours}h gap. Force uploads bypass both; auto uploads respect the gap after any post.
            </div>
            {instagramSettingsNotice && <div className="instagram-settings-notice">{instagramSettingsNotice}</div>}
          </section>
          <section className="youtube-auto-settings" aria-label="YouTube automatic uploads">
            <div>
              <strong>YouTube automatic uploads</strong>
              <span className={youtubeAutoEnabled ? "enabled" : "disabled"}>
                {youtubeAutoEnabled ? "ON" : "OFF"}
              </span>
            </div>
            <button
              type="button"
              disabled={youtubeAutoBusy}
              onClick={() => updateYoutubeAuto(!youtubeAutoEnabled)}
              title="Controls unattended full-video and scheduled YouTube uploads. Force Upload remains explicit."
            >
              {youtubeAutoBusy ? "Saving…" : youtubeAutoEnabled ? "Switch off" : "Switch on"}
            </button>
            <small>Controls the automatic queue and scheduled publisher. Player Force Upload stays available.</small>
            {youtubeAutoNotice && <small className="youtube-auto-notice">{youtubeAutoNotice}</small>}
          </section>
          <div className="panel-foot">
            <span className="hint">
              {mode === "customs"
                ? "↑/↓ naat · Enter open first · T channel · / filters · Esc clear"
                : mode === "audio"
                  ? "J/L seek · ↑/↓ volume · ←/→ track · Space play · M mute · T channel · / filters"
                  : mode === "video"
                    ? "↑/↓ video · J/L ±10s · ←/→ ±5s · Space/K play · F fullscreen · M mute · T channel · / filters"
                    : "↑/↓ Short · Space play · F fullscreen · M mute · T channel · / filters"}
            </span>
            <button onClick={() => refresh()}>Refresh</button>
            <button onClick={() => setFiltersOpen(false)}>Close</button>
          </div>
        </div>
      )}

      {mode === "shorts" ? (
        <main className="feed" ref={feedRef}>
          {filtered.map((item) => {
            const saved = shortProgress[item.id];
            const pct = saved?.pct || 0;
            return (
              <section
                key={item.id}
                data-id={item.id}
                className="slide"
                ref={(el) => {
                  if (el) slides.current[item.id] = el;
                  else delete slides.current[item.id];
                }}
              >
                <div className="player">
                  <video
                    ref={(el) => {
                      if (el) videos.current[item.id] = el;
                      else delete videos.current[item.id];
                    }}
                    src={item.url}
                    muted={shortsMuted}
                    playsInline
                    preload={item.id === activeId ? "metadata" : "none"}
                    onClick={toggleShortPlay}
                    onTimeUpdate={(event) => onShortTime(item.id, event)}
                    onLoadedMetadata={(event) => onShortMeta(item.id, event)}
                    onEnded={() => go(1)}
                  />

                  <div className="info chrome">
                    <div className="info-row">
                      <span className={`chip ${item.channel}`}>{channelLabel(item.channel)}</span>
                      <span className="part">{item.label}</span>
                      {item.uploaded && item.youtubeUrl && (
                        <a
                          className="uploaded"
                          href={item.youtubeUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(event) => event.stopPropagation()}
                        >
                          ↗
                        </a>
                      )}
                    </div>
                    <div className="title" title={item.title}>
                      {item.title}
                    </div>
                    {saved?.position > 1 && <div className="resume">resumed {fmtTime(saved.position)}</div>}
                  </div>

                  <div className="progress">
                    <div style={{ width: `${pct}%` }} />
                  </div>
                </div>
              </section>
            );
          })}
        </main>
      ) : mode === "customs" ? (
        <main className="customs-stage">
          <div className="customs-wrap">
            <div className="customs-head">
              <div>
                <h2>Custom Shorts</h2>
                <p>
                  Not-uploaded clips across all naats by default — choose <strong>Uploaded</strong>{" "}
                  in Status any time to see posted ones.
                </p>
                {docNotice && <p className="doc-notice">{docNotice}</p>}
              </div>
              <div className="customs-counts">
                {[
                  ["queued", "Queued"],
                  ["building", "Building"],
                  ["done", "Ready"],
                  ["uploaded", "Uploaded"],
                  ["failed", "Failed"],
                ]
                  .filter(([key]) => (docs.counts?.[key] || 0) > 0)
                  .map(([key, label]) => (
                    <span key={key} className={`count-pill ${key}`}>
                      {docs.counts[key]} {label}
                    </span>
                  ))}
              </div>
            </div>

            <div className="customs-controls">
              <label>
                <span>Naat</span>
                <select value={docNaat} onChange={(event) => setDocNaat(event.target.value)}>
                  <option value="all">All naats ({docs.documents?.length || 0})</option>
                  {(docs.naats || []).map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title} ({n.count})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Status</span>
                <select value={docStatus} onChange={(event) => setDocStatus(event.target.value)}>
                  {DOC_STATUS_FILTERS.map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="customs-search">
                <span>Search</span>
                <input
                  className="search"
                  value={docQuery}
                  onChange={(event) => setDocQuery(event.target.value)}
                  placeholder="Range, file, error…"
                />
              </label>
              <button
                className="customs-reset"
                onClick={() => {
                  setDocNaat("all");
                  setDocStatus("available");
                  setDocQuery("");
                }}
              >
                Reset
              </button>
            </div>

            {groupedDocs.length === 0 ? (
              <div className="customs-empty">
                <h3>No custom Shorts match</h3>
                <p>Queued clips appear here as soon as you submit them in Audio mode.</p>
              </div>
            ) : (
              groupedDocs.map((group) => (
                <section className="naat-group" key={group.id}>
                  <div className="naat-group-head">
                    <h3 title={group.title}>{group.title}</h3>
                    <span className="naat-count">
                      {group.items.length} clip{group.items.length === 1 ? "" : "s"}
                    </span>
                    {group.items.some(
                      (doc) =>
                        isCustomKey(doc.id) &&
                        !doc.youtubeUploaded &&
                        !doc.instagramUploaded &&
                        doc.status !== "uploaded" &&
                        ["queued", "building", "done", "failed"].includes(doc.status),
                    ) && (
                      <div className="doc-rank group-rank">
                        <input
                          className="doc-rank-input"
                          type="number"
                          min="1"
                          max="9999"
                          placeholder="Group rank"
                          value={groupRankDrafts[group.id] ?? ""}
                          onChange={(event) =>
                            setGroupRankDrafts((drafts) => ({
                              ...drafts,
                              [group.id]: event.target.value,
                            }))
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Enter") saveGroupRank(group, event.currentTarget.value);
                          }}
                          title="Set starting rank for all editable clips in this group (e.g. 5 → 5,6,7...)"
                          aria-label={`Group rank for ${group.title}`}
                        />
                        <button
                          className="doc-rank-set"
                          disabled={groupRankBusy === group.id || !(groupRankDrafts[group.id] ?? "")}
                          onClick={() => saveGroupRank(group, groupRankDrafts[group.id] ?? "")}
                          title="Apply sequential ranks to this group"
                        >
                          {groupRankBusy === group.id ? "…" : "Set"}
                        </button>
                      </div>
                    )}
                    {docNaat === "all" && (
                      <button className="naat-focus" onClick={() => setDocNaat(group.id)}>
                        Focus
                      </button>
                    )}
                    <button
                      className="naat-audio"
                      onClick={() => openAudioFor(group.items[0])}
                      title="Open this naat in Audio mode"
                    >
                      Open audio →
                    </button>
                  </div>
                  <div className="doc-grid">
                    {group.items.map((doc) => {
                      const uploaded = Boolean(
                        doc.youtubeUploaded || doc.instagramUploaded || doc.status === "uploaded",
                      );
                      const pending = ["queued", "building", "failed"].includes(doc.status);
                      return (
                        <article className={`doc-card ${doc.status}`} key={doc.id}>
                          <div className="doc-card-top">
                            <span className={`chip ${doc.channel}`}>{channelLabel(doc.channel)}</span>
                            {pending ? (
                              <span className={`doc-status ${doc.status}`}>
                                {DOC_STATUS_LABEL[doc.status] || doc.status}
                              </span>
                            ) : uploaded ? (
                              <span
                                className="doc-status uploaded"
                                title="Uploaded to YouTube or posted to Instagram"
                              >
                                ✓
                              </span>
                            ) : null}
                          </div>
                          <div className="doc-range">
                            <span>{doc.range}</span>
                            {!uploaded && doc.shortRank != null && (
                              <span className="rank-badge" title="Lower number = selected sooner">
                                RANK {doc.shortRank}
                              </span>
                            )}
                          </div>
                          <div className="doc-meta">
                            {[
                              doc.seconds ? fmtTime(doc.seconds) : "",
                              fmtBytes(doc.bytes),
                              doc.modified ? new Date(doc.modified).toLocaleString() : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                          {isCustomKey(doc.id) && doc.channel === "main" && (
                            <div className="instagram-title-editor">
                              <label htmlFor={`ig-title-${doc.id}`}>Instagram Reel title</label>
                              <div className="instagram-title-row">
                                <input
                                  id={`ig-title-${doc.id}`}
                                  type="text"
                                  maxLength={160}
                                  placeholder={doc.naat || "Write a title for this clip"}
                                  value={instagramTitleDrafts[doc.id] ?? doc.instagramTitle ?? ""}
                                  disabled={doc.instagramUploaded}
                                  onChange={(event) =>
                                    setInstagramTitleDrafts((drafts) => ({
                                      ...drafts,
                                      [doc.id]: event.target.value,
                                    }))
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter") {
                                      event.preventDefault();
                                      saveInstagramTitle(doc, event.currentTarget.value);
                                    }
                                  }}
                                  title="The [No Explanation] prefix is added automatically to the Reel caption."
                                />
                                <button
                                  type="button"
                                  disabled={doc.instagramUploaded || instagramTitleBusy === doc.id}
                                  onClick={() => saveInstagramTitle(
                                    doc,
                                    instagramTitleDrafts[doc.id] ?? doc.instagramTitle ?? "",
                                  )}
                                >
                                  {instagramTitleBusy === doc.id ? "Saving…" : "Save"}
                                </button>
                              </div>
                              <small>
                                Prefix added automatically: <strong>[No Explanation]</strong>
                                {doc.instagramUploaded ? " · already posted" : ""}
                              </small>
                            </div>
                          )}
                          {doc.error && (
                            <div className="doc-error" title={doc.error}>
                              {doc.error}
                            </div>
                          )}
                          <div className="doc-actions">
                            {isCustomKey(doc.id) && !uploaded && (
                              <div className="doc-rank">
                                <input
                                  className="doc-rank-input"
                                  type="number"
                                  min="1"
                                  max="9999"
                                  placeholder="Rank"
                                  value={rankDrafts[doc.id] ?? (doc.shortRank ?? "")}
                                  onChange={(event) =>
                                    setRankDrafts((drafts) => ({
                                      ...drafts,
                                      [doc.id]: event.target.value,
                                    }))
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter") saveShortRank(doc, event.currentTarget.value);
                                  }}
                                  title="1 = highest. Lower ranks are selected first for Reels + Shorts."
                                  aria-label={`Rank for ${doc.naat} ${doc.range}`}
                                />
                                <button
                                  className="doc-rank-set"
                                  disabled={
                                    rankBusy === doc.id || !(rankDrafts[doc.id] ?? doc.shortRank)
                                  }
                                  onClick={() => saveShortRank(doc, rankDrafts[doc.id] ?? doc.shortRank)}
                                  title="Save rank (1 = highest)"
                                >
                                  {rankBusy === doc.id ? "…" : "Set"}
                                </button>
                                {doc.shortRank != null && (
                                  <button
                                    className="doc-rank-reset"
                                    disabled={rankBusy === doc.id}
                                    onClick={() => {
                                      setRankDrafts((drafts) => ({ ...drafts, [doc.id]: "" }));
                                      saveShortRank(doc, "");
                                    }}
                                    title="Remove this Short's rank"
                                  >
                                    Reset
                                  </button>
                                )}
                              </div>
                            )}
                            {doc.channel === "main" && (
                              <button
                                className="doc-ig-force"
                                disabled={
                                  igForceBusy === doc.id ||
                                  igForceJobs[doc.id]?.state === "running"
                                }
                                onClick={() => forceInstagram(doc)}
                                title="Start a real Instagram upload now (bypasses daily cap and 2h gap; auto uploads still respect the 2h gap after it)"
                              >
                                {igForceBusy === doc.id || igForceJobs[doc.id]?.state === "running"
                                  ? "Posting…"
                                  : "Force IG ↗"}
                              </button>
                            )}
                            {doc.url && (
                              <button className="doc-view" onClick={() => openShortModal(doc)}>
                                View Short ↗
                              </button>
                            )}
                            <button className="doc-audio" onClick={() => openAudioFor(doc)}>
                              Audio
                            </button>
                            {doc.youtubeUrl && (
                              <a href={doc.youtubeUrl} target="_blank" rel="noreferrer" className="doc-yt">
                                YouTube ↗
                              </a>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>
        </main>
      ) : mode === "video" ? (
        <main className="video-stage">
          {currentVideo && (
            <div className="video-layout">
              <section className="video-player-wrap">
                <video
                  key={currentVideo.id}
                  ref={videoRef}
                  className="video-player"
                  src={currentVideo.url}
                  poster={currentVideo.thumb}
                  controls
                  playsInline
                  preload="metadata"
                  muted={videoMuted}
                  onClick={playVideoFromClick}
                  onLoadedMetadata={(event) => {
                    event.currentTarget.volume = 1;
                    event.currentTarget.muted = videoMuted;
                    setVideoDuration(event.currentTarget.duration || 0);
                  }}
                  onEnded={() => go(1)}
                />
                <div className="video-meta">
                  <span className={`chip ${currentVideo.channel}`}>
                    {channelLabel(currentVideo.channel)}
                  </span>
                  <span className="part">{currentVideo.label}</span>
                  {currentVideo.uploaded && currentVideo.youtubeUrl && (
                    <a href={currentVideo.youtubeUrl} target="_blank" rel="noreferrer">
                      YouTube ↗
                    </a>
                  )}
                  {renderYoutubeUploadControls(currentVideo)}
                </div>
                <h1 className="track-title" title={currentVideo.title}>
                  {currentVideo.title}
                </h1>
                {docNotice && <p className="doc-notice">{docNotice}</p>}
                {renderClipPanel(currentVideo)}
              </section>

              <nav className="track-list" aria-label="Videos">
                {filtered.map((item, index) => (
                  <button
                    key={item.id}
                    className={`track-item${index === videoIndex ? " on" : ""}`}
                    onClick={() => go(index - videoIndex)}
                    title={item.title}
                  >
                    {item.thumb && <img className="t-thumb" src={item.thumb} alt="" loading="lazy" />}
                    <span className="t-text">
                      <span className={`chip ${item.channel}`}>{channelLabel(item.channel)}</span>
                      <span className="t-title">{item.title}</span>
                      <span className="t-label">{item.label}</span>
                    </span>
                  </button>
                ))}
              </nav>
            </div>
          )}
        </main>
      ) : (
        <main className="audio-stage">
          {currentTrack && (
            <div className="audio-layout">
              <section className="now-playing">
                <div
                  className={`art ${currentTrack.channel}`}
                  style={
                    currentTrack.thumb
                      ? {
                          backgroundImage: `linear-gradient(180deg, rgba(0,0,0,0.1), rgba(0,0,0,0.88)), url(${currentTrack.thumb})`,
                        }
                      : undefined
                  }
                >
                  <span className="art-brand">{channelLabel(currentTrack.channel)}</span>
                  <span className="art-title">{currentTrack.title}</span>
                </div>

                <div className="track-meta">
                  <span className={`chip ${currentTrack.channel}`}>{channelLabel(currentTrack.channel)}</span>
                  <span className="part">{currentTrack.label}</span>
                  {currentTrack.uploaded && currentTrack.youtubeUrl && (
                    <a href={currentTrack.youtubeUrl} target="_blank" rel="noreferrer" className="uploaded">
                      ↗
                    </a>
                  )}
                  {renderYoutubeUploadControls(currentTrack)}
                </div>
                <h1 className="track-title" title={currentTrack.title}>
                  {currentTrack.title}
                </h1>
                {docNotice && <p className="doc-notice">{docNotice}</p>}

                <div className="seek-row">
                  <span>{fmtTime(position)}</span>
                  <input
                    type="range"
                    min="0"
                    max={duration || 0}
                    step="0.1"
                    value={Math.min(position, duration || 0)}
                    onChange={(event) => {
                      const audio = audioRef.current;
                      if (!audio) return;
                      audio.currentTime = Number(event.target.value);
                      setPosition(audio.currentTime);
                    }}
                  />
                  <span>{fmtTime(duration)}</span>
                </div>

                <div className="controls">
                  <button className="ctrl" onClick={() => go(-1)} title="Previous (←)">
                    ⏮
                  </button>
                  <button className="ctrl play" onClick={toggleAudioPlay} title="Play / pause (Space)">
                    {audioPlaying ? "⏸" : "▶"}
                  </button>
                  <button className="ctrl" onClick={() => go(1)} title="Next (→)">
                    ⏭
                  </button>
                  <div className="volume">
                    <button className="ctrl" onClick={() => setAudioMuted((value) => !value)} title="Mute (M)">
                      {audioMuted ? "🔇" : "🔊"}
                    </button>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      title="Volume (↑ / ↓)"
                      value={audioMuted ? 0 : volume}
                      onChange={(event) => {
                        setVolume(Number(event.target.value));
                        setAudioMuted(false);
                      }}
                    />
                  </div>
                </div>

                {renderClipPanel(currentTrack)}

                <audio
                  ref={audioRef}
                  src={currentTrack.url}
                  preload="metadata"
                  onLoadedMetadata={onAudioMeta}
                  onTimeUpdate={onAudioTime}
                  onEnded={() => go(1)}
                  onPlay={() => setAudioPlaying(true)}
                  onPause={() => setAudioPlaying(false)}
                />
              </section>

              <nav className="track-list" aria-label="Audio tracks">
                {filtered.map((item, index) => (
                  <button
                    key={item.id}
                    className={`track-item${index === audioIndex ? " on" : ""}`}
                    onClick={() => go(index - audioIndex)}
                    title={item.title}
                  >
                    {item.thumb && <img className="t-thumb" src={item.thumb} alt="" loading="lazy" />}
                    <span className="t-text">
                      <span className={`chip ${item.channel}`}>{channelLabel(item.channel)}</span>
                      <span className="t-title">{item.title}</span>
                      <span className="t-label">{item.label}</span>
                    </span>
                  </button>
                ))}
              </nav>
            </div>
          )}
        </main>
      )}

      {!loading && mode !== "customs" && !filtered.length && (
        <div className="empty">
          <h2>Nothing here</h2>
          <p>Press / to change filters.</p>
        </div>
      )}

      {modalDoc && (
        <div className="modal-backdrop" onMouseDown={() => setModalDoc(null)}>
          <section
            className="short-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Custom Short ${modalDoc.range || ""}`}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="short-modal-head">
              <div>
                <span className={`chip ${modalDoc.channel}`}>{channelLabel(modalDoc.channel)}</span>
                <strong>{modalDoc.naat}</strong>
                <span className="short-modal-range">{modalDoc.range}</span>
                {modalDoc.shortRank != null && (
                  <span className="rank-badge">RANK {modalDoc.shortRank}</span>
                )}
              </div>
              <button className="modal-close" onClick={() => setModalDoc(null)} title="Close (Esc)">
                ✕
              </button>
            </header>
            <video
              key={modalDoc.id}
              className="short-modal-video"
              src={modalDoc.url}
              controls
              autoPlay
              playsInline
              preload="metadata"
              onLoadedMetadata={(event) => {
                event.currentTarget.muted = false;
                event.currentTarget.volume = 1;
              }}
            />
            <footer className="short-modal-foot">
              <span>{fmtBytes(modalDoc.bytes)}</span>
              {docNotice && (
                <span className="modal-notice" title={docNotice}>
                  {docNotice}
                </span>
              )}
              <div className="short-modal-actions">
                {modalDoc.channel === "main" && (
                  <button
                    className="doc-ig-force"
                    disabled={
                      igForceBusy === modalDoc.id ||
                      igForceJobs[modalDoc.id]?.state === "running"
                    }
                    onClick={() => forceInstagram(modalDoc)}
                    title="Start a real Instagram upload now (bypasses daily cap and 2h gap; auto uploads still respect the 2h gap after it)"
                  >
                    {igForceBusy === modalDoc.id || igForceJobs[modalDoc.id]?.state === "running"
                      ? "Posting…"
                      : "Force IG ↗"}
                  </button>
                )}
                <button
                  className="modal-open-feed"
                  onClick={() => {
                    viewShort(modalDoc.id);
                    setModalDoc(null);
                  }}
                >
                  Open in Shorts feed →
                </button>
              </div>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}

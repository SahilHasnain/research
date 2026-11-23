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
  done: "Done",
  uploaded: "Uploaded",
  failed: "Failed",
};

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
  const [library, setLibrary] = useState({ shorts: [], audio: [] });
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

  // Audio state
  const [audioIndex, setAudioIndex] = useState(0);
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
  const [docStatus, setDocStatus] = useState("all");
  const [docQuery, setDocQuery] = useState("");

  const shortProgressRef = useRef(shortProgress);
  const audioProgressRef = useRef(audioProgress);
  const lastShortSave = useRef(0);
  const lastAudioSave = useRef(0);
  const videos = useRef({});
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
      setLibrary({ shorts: data.shorts || [], audio: data.audio || [] });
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
    if (mode !== "customs") return;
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
      if (docStatus !== "all" && doc.status !== docStatus) return false;
      if (channel !== "all" && doc.channel !== channel) return false;
      if (!needle) return true;
      return [doc.naat, doc.range, doc.channel, doc.file, doc.error || ""]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [docs.documents, docNaat, docStatus, docQuery, channel]);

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
  }, [filtered, activeId, audioIndex, mode]);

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
      const from = activeIndex < 0 ? 0 : activeIndex;
      const next = Math.max(0, Math.min(filtered.length - 1, from + delta));
      slides.current[filtered[next].id]?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [filtered, activeIndex, audioIndex, mode],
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
    const el = slides.current[activeId]?.querySelector(".player");
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.();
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

  const clipFromHere = useCallback(() => {
    const time = audioRef.current?.currentTime;
    if (!Number.isFinite(time)) return;
    const from = Math.floor(time);
    const to = duration > 0 ? Math.min(Math.floor(duration), from + 60) : from + 60;
    setClipStart(fmtTime(from));
    setClipEnd(fmtTime(Math.max(from + 2, to)));
    setClipNotice(null);
    setClipError(null);
  }, [duration]);

  const submitClip = useCallback(
    async (event) => {
      event.preventDefault();
      setClipError(null);
      setClipNotice(null);
      const track = currentTrack;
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
      if (duration > 0 && to > duration + 0.5) {
        setClipError(`This track ends at ${fmtTime(duration)}.`);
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
        const nextEnd = duration > 0 ? Math.min(duration, to + span) : to + span;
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
    [currentTrack, clipStart, clipEnd, duration, clipSync],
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

  useEffect(() => {
    if (filtersOpen) searchRef.current?.focus();
  }, [filtersOpen]);

  useEffect(() => {
    const onKey = (event) => {
      const tag = event.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        if (event.key === "Escape") setFiltersOpen(false);
        return;
      }
      const key = event.key.toLowerCase();

      if (key === "t") {
        event.preventDefault();
        setChannel((value) => (value === "teenage" ? "main" : "teenage"));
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
        if (event.key === "ArrowDown" || key === "j") {
          event.preventDefault();
          cycleNaat(1);
        } else if (event.key === "ArrowUp" || key === "k") {
          event.preventDefault();
          cycleNaat(-1);
        } else if (event.key === "Enter") {
          event.preventDefault();
          const first = filteredDocs.find((doc) => doc.url);
          if (first) viewShort(first.id);
        } else if (event.key === "/") {
          event.preventDefault();
          setFiltersOpen(true);
        } else if (event.key === "Escape") {
          setFiltersOpen(false);
          setDocNaat("all");
          setDocStatus("all");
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
  }, [go, toggleAudioPlay, toggleShortPlay, toggleFullscreen, seekAudio, mode, cycleNaat, filteredDocs, viewShort]);

  const isMuted = mode === "audio" ? audioMuted : shortsMuted;
  const toggleMute = () => {
    if (mode === "audio") setAudioMuted((value) => !value);
    else setShortsMuted((value) => !value);
  };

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
          {mode === "shorts" && (
            <button className="icon" onClick={toggleFullscreen} title="Fullscreen (F)">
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
              <button className={mode === "customs" ? "on" : ""} onClick={() => setMode("customs")}>
                Customs
              </button>
            </div>
          </div>
          <div className="panel-row">
            <span>Channel</span>
            <div className="seg">
              {["all", "main", "teenage"].map((value) => (
                <button
                  key={value}
                  className={channel === value ? "on" : ""}
                  onClick={() => setChannel(value)}
                >
                  {value === "all" ? "All" : value === "main" ? "Main" : "Teenage"}
                </button>
              ))}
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
          <div className="panel-foot">
            <span className="hint">
              {mode === "customs"
                ? "↑/↓ naat · Enter open first · T channel · / filters · Esc clear"
                : mode === "audio"
                  ? "J/L seek · ↑/↓ volume · ←/→ track · Space play · M mute · T channel · / filters"
                  : "↑/↓ Short · Space play · F fullscreen · M mute · T channel · / filters"}
            </span>
            <button onClick={() => refresh()}>Refresh</button>
            <button onClick={() => setFiltersOpen(false)}>Done</button>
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
                <p>Every locally built clip across all naats — queued, building, and done.</p>
              </div>
              <div className="customs-counts">
                {[
                  ["queued", "Queued"],
                  ["building", "Building"],
                  ["done", "Done"],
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
                  <option value="all">Any status</option>
                  {Object.entries(DOC_STATUS_LABEL).map(([key, label]) => (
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
                  setDocStatus("all");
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
                    {group.items.map((doc) => (
                      <article className={`doc-card ${doc.status}`} key={doc.id}>
                        <div className="doc-card-top">
                          <span className={`chip ${doc.channel}`}>{channelLabel(doc.channel)}</span>
                          <span className={`doc-status ${doc.status}`}>
                            {DOC_STATUS_LABEL[doc.status] || doc.status}
                          </span>
                        </div>
                        <div className="doc-range">{doc.range}</div>
                        <div className="doc-meta">
                          {[
                            doc.seconds ? fmtTime(doc.seconds) : "",
                            fmtBytes(doc.bytes),
                            doc.modified ? new Date(doc.modified).toLocaleString() : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                        {doc.error && (
                          <div className="doc-error" title={doc.error}>
                            {doc.error}
                          </div>
                        )}
                        <div className="doc-actions">
                          {doc.url && (
                            <button className="doc-view" onClick={() => viewShort(doc.id)}>
                              View Short →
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
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>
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
                </div>
                <h1 className="track-title" title={currentTrack.title}>
                  {currentTrack.title}
                </h1>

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

                <div className="clip-panel">
                  <button
                    className={`clip-toggle${clipOpen ? " on" : ""}`}
                    onClick={() => setClipOpen((value) => !value)}
                    title="Queue a custom Short from this track"
                  >
                    ✂ Make Short
                    {clipJobs.length > 0 && <em className="clip-badge">{clipJobs.length}</em>}
                    <span>{clipOpen ? "−" : "+"}</span>
                  </button>

                  {clipOpen && (
                    <form className="clip-form" onSubmit={submitClip}>
                      <div className="clip-hint">
                        Cut a 9:16 Short from this {channelLabel(currentTrack.channel)} track.{" "}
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
                    </form>
                  )}
                </div>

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
    </div>
  );
}

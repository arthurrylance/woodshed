"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChordSeg } from "@/lib/dsp";
import { chordLabel } from "@/lib/music";

export type Track = { id: string; name: string; url: string };
type Mix = Record<string, { vol: number; mute: boolean; solo: boolean }>;

const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

export default function Player({ tracks, chords, flats, duration: hintDuration }: {
  tracks: Track[]; chords: ChordSeg[]; flats: boolean; duration: number;
}) {
  const els = useRef<Record<string, HTMLAudioElement | null>>({});
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(hintDuration);
  const [rate, setRate] = useState(1);
  const [loop, setLoop] = useState<{ a: number | null; b: number | null }>({ a: null, b: null });
  const [mix, setMix] = useState<Mix>({});
  const timeRef = useRef(0);
  const laneRef = useRef<HTMLDivElement>(null);
  const [laneW, setLaneW] = useState(800);
  useEffect(() => {
    const el = laneRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setLaneW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const loopRef = useRef(loop);
  loopRef.current = loop;

  const trackKey = tracks.map((t) => t.id).join(",");
  // (Re)initialise mix when the track set changes
  useEffect(() => {
    const hasStems = tracks.length > 1;
    setMix((prev) => {
      const next: Mix = {};
      for (const t of tracks) next[t.id] = prev[t.id] ?? { vol: 1, mute: t.id === "mix" && hasStems, solo: false };
      if (hasStems && next.mix) next.mix.mute = true;
      return next;
    });
    setPlaying(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey]);

  const list = () => tracks.map((t) => els.current[t.id]).filter(Boolean) as HTMLAudioElement[];
  const master = () => els.current[tracks[0]?.id];

  // Apply volumes
  const anySolo = Object.values(mix).some((m) => m.solo);
  useEffect(() => {
    for (const t of tracks) {
      const el = els.current[t.id];
      const m = mix[t.id];
      if (!el || !m) continue;
      el.volume = anySolo ? (m.solo ? m.vol : 0) : m.mute ? 0 : m.vol;
    }
  }, [mix, anySolo, tracks]);

  useEffect(() => {
    for (const el of list()) { el.playbackRate = rate; el.preservesPitch = true; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rate, trackKey]);

  const seek = useCallback((t: number) => {
    const tt = Math.max(0, Math.min(t, duration || t));
    for (const el of list()) el.currentTime = tt;
    timeRef.current = tt;
    setTime(tt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey, duration]);

  const toggle = useCallback(async () => {
    const all = list();
    if (!all.length) return;
    if (playing) { all.forEach((e) => e.pause()); setPlaying(false); return; }
    const t = master()?.currentTime ?? 0;
    all.forEach((e) => (e.currentTime = t));
    try { await Promise.all(all.map((e) => e.play())); setPlaying(true); } catch { setPlaying(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, trackKey]);

  // Clock (rAF, for the UI) + drift correction and A/B loop (interval, keeps running in background tabs)
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const frame = () => {
      const m = master();
      if (m) { timeRef.current = m.currentTime; setTime(m.currentTime); }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    const iv = setInterval(() => {
      const m = master();
      if (!m) return;
      if (m.ended) { setPlaying(false); return; }
      const t = m.currentTime;
      const { a, b } = loopRef.current;
      if (a != null && b != null && b > a && t >= b) { seek(a); return; }
      // Keep followers locked to the master: nudge speed for small drift, seek for big jumps
      const r = rateRef.current;
      for (const el of list()) {
        if (el === m || el.seeking) continue;
        const drift = t - el.currentTime;
        if (Math.abs(drift) > 0.25) { el.currentTime = t; el.playbackRate = r; }
        else if (Math.abs(drift) > 0.03) el.playbackRate = r * (1 + Math.max(-0.08, Math.min(0.08, drift * 2)));
        else if (Math.abs(drift) < 0.01 && el.playbackRate !== r) el.playbackRate = r;
      }
    }, 100);
    return () => { cancelAnimationFrame(raf); clearInterval(iv); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, trackKey, seek]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.code === "Space") { e.preventDefault(); toggle(); }
      if (e.code === "ArrowLeft") seek(timeRef.current - 5);
      if (e.code === "ArrowRight") seek(timeRef.current + 5);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, seek]);

  const played = useMemo(() => chords.filter((c) => c.quality !== "N"), [chords]);
  const curIdx = chords.findIndex((c) => time >= c.start && time < c.end);
  const cur = chords[curIdx];
  const next = chords.slice(curIdx + 1).find((c) => c.quality !== "N");
  const label = (c?: ChordSeg) => (!c || c.quality === "N" ? "—" : chordLabel(c.root, c.quality, flats));
  const D = duration || 1;

  const setM = (id: string, patch: Partial<Mix[string]>) => setMix((m) => ({ ...m, [id]: { ...m[id], ...patch } }));

  return (
    <div className="player">
      {tracks.map((t) => (
        <audio
          key={t.id}
          ref={(el) => { els.current[t.id] = el; }}
          src={t.url}
          preload="auto"
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            if (isFinite(el.duration)) setDuration((d) => Math.max(d, el.duration));
            if (timeRef.current) el.currentTime = timeRef.current;
          }}
        />
      ))}

      <div className="nowchord">
        <div>
          <span className="tiny">Now</span>
          <span className="chordbig">{label(cur)}</span>
        </div>
        <div className="muted">
          <span className="tiny">Next</span>
          <span className="chordnext">{label(next)}</span>
        </div>
      </div>

      <div className="transport">
        <button className="play" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
          {playing ? <svg viewBox="0 0 24 24" width="22" height="22"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
            : <svg viewBox="0 0 24 24" width="22" height="22"><path d="M7 5l12 7-12 7z" /></svg>}
        </button>
        <span className="mono time">{fmt(time)}</span>
        <div className="timeline" onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          seek(((e.clientX - r.left) / r.width) * D);
        }}>
          <div className="lane" ref={laneRef}>
            {played.map((c, i) => (
              <div key={i} className={`seg ${c === cur ? "cur" : ""}`} style={{ left: `${(c.start / D) * 100}%`, width: `${((c.end - c.start) / D) * 100}%` }} title={label(c)}>
                {((c.end - c.start) / D) * laneW > 26 && <span>{label(c)}</span>}
              </div>
            ))}
          </div>
          <div className="bar">
            <div className="fill" style={{ width: `${(time / D) * 100}%` }} />
            {loop.a != null && <div className="loopzone" style={{ left: `${(loop.a / D) * 100}%`, width: `${(((loop.b ?? time) - loop.a) / D) * 100}%` }} />}
          </div>
        </div>
        <span className="mono time muted">{fmt(duration)}</span>
      </div>

      <div className="row gap wrap controls">
        <div className="seg">
          <button className={loop.a != null ? "on" : ""} onClick={() => setLoop({ a: time, b: null })}>A</button>
          <button className={loop.b != null ? "on" : ""} disabled={loop.a == null} onClick={() => setLoop((l) => ({ ...l, b: time > (l.a ?? 0) ? time : null }))}>B</button>
          <button disabled={loop.a == null} onClick={() => setLoop({ a: null, b: null })}>Clear loop</button>
        </div>
        <label className="speed">
          <span className="tiny">Speed</span>
          <input type="range" min={0.5} max={1.25} step={0.05} value={rate} onChange={(e) => setRate(Number(e.target.value))} />
          <span className="mono">{Math.round(rate * 100)}%</span>
        </label>
      </div>

      <div className="mixer">
        {tracks.map((t) => {
          const m = mix[t.id];
          if (!m) return null;
          const audible = anySolo ? m.solo : !m.mute;
          return (
            <div key={t.id} className={`track ${audible ? "" : "off"}`}>
              <span className="tname">{t.name}</span>
              <input type="range" min={0} max={1} step={0.01} value={m.vol} onChange={(e) => setM(t.id, { vol: Number(e.target.value) })} aria-label={`${t.name} volume`} />
              <button className={`pill ${m.mute ? "on" : ""}`} onClick={() => setM(t.id, { mute: !m.mute })}>M</button>
              <button className={`pill ${m.solo ? "on" : ""}`} onClick={() => setM(t.id, { solo: !m.solo })}>S</button>
              <a className="pill dl" href={t.url} download target="_blank" rel="noreferrer" aria-label={`Download ${t.name}`}>↓</a>
            </div>
          );
        })}
      </div>
    </div>
  );
}

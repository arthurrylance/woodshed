"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChordSeg } from "@/lib/dsp";
import { chordLabel } from "@/lib/music";

export type Track = { id: string; name: string; url: string };
type Mix = Record<string, { vol: number; mute: boolean; solo: boolean }>;
type Loop = { a: number; b: number; on: boolean } | null;

const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const fmtP = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

/** Pick which beat in each group of 4 is the downbeat: the phase where chords change most. */
function downbeatPhase(beats: number[], chords: ChordSeg[]) {
  if (beats.length < 8) return 0;
  const counts = [0, 0, 0, 0];
  for (const c of chords) {
    if (c.quality === "N") continue;
    let best = -1, bd = Infinity;
    for (let i = 0; i < beats.length; i++) { const d = Math.abs(beats[i] - c.start); if (d < bd) { bd = d; best = i; } }
    if (best >= 0 && bd < 0.15) counts[best % 4]++;
  }
  return counts.indexOf(Math.max(...counts));
}

export default function Player({ tracks, chords, beats, flats, duration: hintDuration }: {
  tracks: Track[]; chords: ChordSeg[]; beats: number[]; flats: boolean; duration: number;
}) {
  const els = useRef<Record<string, HTMLAudioElement | null>>({});
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(hintDuration);
  const [rate, setRate] = useState(1);
  const [loop, setLoop] = useState<Loop>(null);
  const [mix, setMix] = useState<Mix>({});
  const timeRef = useRef(0);
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const loopRef = useRef(loop);
  loopRef.current = loop;
  const timelineRef = useRef<HTMLDivElement>(null);
  const [laneW, setLaneW] = useState(800);

  useEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setLaneW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const trackKey = tracks.map((t) => t.id).join(",");
  useEffect(() => {
    const hasStems = tracks.length > 1;
    setMix((prev) => {
      const next: Mix = {};
      for (const t of tracks) next[t.id] = prev[t.id] ?? { vol: 1, mute: false, solo: false };
      if (hasStems && next.mix) next.mix.mute = true;
      return next;
    });
    setPlaying(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey]);

  const list = () => tracks.map((t) => els.current[t.id]).filter(Boolean) as HTMLAudioElement[];
  const master = () => els.current[tracks[0]?.id];
  const D = duration || 1;

  // Volumes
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
    let t = master()?.currentTime ?? 0;
    const l = loopRef.current;
    if (l?.on && (t < l.a || t >= l.b)) t = l.a; // start inside the loop
    all.forEach((e) => (e.currentTime = t));
    try { await Promise.all(all.map((e) => e.play())); setPlaying(true); } catch { setPlaying(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, trackKey]);

  // Loop check runs on every animation frame (tight) and on an interval (background tabs)
  const checkLoop = useCallback((t: number) => {
    const l = loopRef.current;
    if (l?.on && l.b > l.a && t >= l.b - 0.01) { seek(l.a); return true; }
    return false;
  }, [seek]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const frame = () => {
      const m = master();
      if (m && !checkLoop(m.currentTime)) { timeRef.current = m.currentTime; setTime(m.currentTime); }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    const iv = setInterval(() => {
      const m = master();
      if (!m) return;
      if (m.ended) { setPlaying(false); return; }
      const t = m.currentTime;
      if (checkLoop(t)) return;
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
  }, [playing, trackKey, checkLoop]);

  // ----- beats, bars, chords -----
  const phase = useMemo(() => downbeatPhase(beats, chords), [beats, chords]);
  const snap = useCallback((t: number) => {
    if (!beats.length) return t;
    let best = beats[0];
    for (const b of beats) if (Math.abs(b - t) < Math.abs(best - t)) best = b;
    return Math.abs(best - t) < 0.4 ? best : t;
  }, [beats]);
  const played = useMemo(() => chords.filter((c) => c.quality !== "N"), [chords]);
  const curIdx = chords.findIndex((c) => time >= c.start && time < c.end);
  const cur = chords[curIdx];
  const next = chords.slice(curIdx + 1).find((c) => c.quality !== "N");
  const label = (c?: ChordSeg) => (!c || c.quality === "N" ? "—" : chordLabel(c.root, c.quality, flats));

  const loopBars = (n: number) => {
    const t = timeRef.current;
    if (beats.length < 4) { setLoop({ a: t, b: Math.min(D, t + n * 2), on: true }); return; }
    // last downbeat at or before t
    let i = 0;
    for (let k = 0; k < beats.length; k++) if (beats[k] <= t + 0.05 && k % 4 === phase) i = k;
    const a = beats[i];
    const end = beats[i + n * 4] ?? Math.min(D, a + (n * 4 * (beats[1] - beats[0])));
    setLoop({ a, b: end, on: true });
    if (t < a || t > end) seek(a);
  };
  const loopChord = (c?: ChordSeg) => {
    const ch = c ?? cur;
    if (!ch || ch.quality === "N") return;
    setLoop({ a: ch.start, b: ch.end, on: true });
    if (timeRef.current < ch.start || timeRef.current >= ch.end) seek(ch.start);
  };

  // ----- timeline pointer interaction: click = seek, drag = make a loop, drag edges = adjust -----
  const drag = useRef<{ mode: "new" | "a" | "b"; x0: number; t0: number; moved: boolean } | null>(null);
  const tAt = (clientX: number) => {
    const r = timelineRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(D, ((clientX - r.left) / r.width) * D));
  };
  const onDown = (e: React.PointerEvent, mode: "new" | "a" | "b") => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { mode, x0: e.clientX, t0: tAt(e.clientX), moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (Math.abs(e.clientX - d.x0) > 5) d.moved = true;
    if (!d.moved) return;
    const t = tAt(e.clientX);
    if (d.mode === "new") setLoop({ a: Math.min(d.t0, t), b: Math.max(d.t0, t), on: true });
    else setLoop((l) => {
      if (!l) return l;
      const a = d.mode === "a" ? Math.min(t, l.b - 0.2) : l.a;
      const b = d.mode === "b" ? Math.max(t, l.a + 0.2) : l.b;
      return { ...l, a, b };
    });
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved && d.mode === "new") { seek(tAt(e.clientX)); return; }
    // snap the finished loop to the nearest beats
    setLoop((l) => {
      if (!l) return l;
      const a = snap(l.a), b = snap(l.b);
      if (b - a < 0.2) return l;
      if (timeRef.current < a || timeRef.current >= b) seek(a);
      return { ...l, a, b };
    });
  };

  // Keyboard: space play/pause, ←/→ seek, L toggles loop
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.code === "Space") { e.preventDefault(); toggle(); }
      if (e.code === "ArrowLeft") seek(timeRef.current - 5);
      if (e.code === "ArrowRight") seek(timeRef.current + 5);
      if (e.code === "KeyL") setLoop((l) => (l ? { ...l, on: !l.on } : l));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, seek]);

  const setM = (id: string, patch: Partial<Mix[string]>) => setMix((m) => ({ ...m, [id]: { ...m[id], ...patch } }));
  const pct = (t: number) => `${(t / D) * 100}%`;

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

      {(() => {
        const WIN = laneW < 500 ? 7 : 11, PRE = WIN * 0.22;
        const w0 = time - PRE, w1 = w0 + WIN;
        const x = (t: number) => `${((t - w0) / WIN) * 100}%`;
        return (
          <div className="strip" aria-label="Upcoming chords">
            {beats.filter((b) => b > w0 && b < w1).map((b, i) => <span key={i} className="tick" style={{ left: x(b) }} />)}
            {loop && loop.b > w0 && loop.a < w1 && (
              <div className={`striploop ${loop.on ? "" : "off"}`} style={{ left: x(Math.max(loop.a, w0)), width: `${((Math.min(loop.b, w1) - Math.max(loop.a, w0)) / WIN) * 100}%` }} />
            )}
            {played.filter((c) => c.end > w0 && c.start < w1).map((c, i) => {
              const a = Math.max(c.start, w0), b = Math.min(c.end, w1);
              return (
                <button key={i} className={`chip ${c === cur ? "cur" : c.end <= time ? "past" : ""}`}
                  style={{ left: x(a), width: `calc(${((b - a) / WIN) * 100}% - 3px)` }}
                  onClick={() => seek(c.start)} onDoubleClick={() => loopChord(c)} title="Click to jump · double-click to loop">
                  {c.start >= w0 - 0.05 || c === cur ? label(c) : ""}
                </button>
              );
            })}
            <span className="striphead" style={{ left: `${(PRE / WIN) * 100}%` }} />
          </div>
        );
      })()}

      <div className="transport">
        <button className="play" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
          {playing ? <svg viewBox="0 0 24 24" width="22" height="22"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
            : <svg viewBox="0 0 24 24" width="22" height="22"><path d="M7 5l12 7-12 7z" /></svg>}
        </button>
        <span className="mono time">{fmt(time)}</span>
        <div className="timeline" ref={timelineRef} onPointerDown={(e) => onDown(e, "new")} onPointerMove={onMove} onPointerUp={onUp}>
          <div className="lane">
            {played.map((c, i) => (
              <div key={i} className={`seg ${c === cur ? "cur" : ""}`} style={{ left: pct(c.start), width: pct(c.end - c.start) }} title={`${label(c)} — double-click to loop`}
                onDoubleClick={(e) => { e.stopPropagation(); loopChord(c); }}>
                {((c.end - c.start) / D) * laneW > 20 && <span>{label(c)}</span>}
              </div>
            ))}
          </div>
          <div className="bar">
            <div className="fill" style={{ width: pct(time) }} />
          </div>
          {loop && (
            <div className={`loopzone ${loop.on ? "" : "off"}`} style={{ left: pct(loop.a), width: pct(loop.b - loop.a) }}>
              <span className="handle l" onPointerDown={(e) => onDown(e, "a")} onPointerMove={onMove} onPointerUp={onUp} />
              <span className="handle r" onPointerDown={(e) => onDown(e, "b")} onPointerMove={onMove} onPointerUp={onUp} />
            </div>
          )}
          <div className="playhead" style={{ left: pct(time) }} />
        </div>
        <span className="mono time muted">{fmt(duration)}</span>
      </div>

      <div className="looprow">
        <span className="tiny">Loop</span>
        <div className="seg">
          <button onClick={() => loopChord()} disabled={!cur || cur.quality === "N"}>This chord</button>
          <button onClick={() => loopBars(1)}>1 bar</button>
          <button onClick={() => loopBars(2)}>2 bars</button>
          <button onClick={() => loopBars(4)}>4 bars</button>
        </div>
        {loop ? (
          <>
            <button className={`pill wide ${loop.on ? "on" : ""}`} onClick={() => setLoop({ ...loop, on: !loop.on })} title="Toggle loop (L)">
              {loop.on ? "Looping" : "Loop off"}
            </button>
            <span className="mono muted small">{fmtP(loop.a)} – {fmtP(loop.b)}</span>
            <button className="linkbtn" onClick={() => setLoop(null)}>Clear</button>
          </>
        ) : (
          <span className="muted small hint">or drag across the timeline</span>
        )}
      </div>

      <div className="row gap wrap controls">
        <label className="speed">
          <span className="tiny">Speed</span>
          <input type="range" min={0.5} max={1.25} step={0.05} value={rate} onChange={(e) => setRate(Number(e.target.value))} />
          <span className="mono">{Math.round(rate * 100)}%</span>
        </label>
        <div className="seg">
          {[0.5, 0.75, 1].map((r) => <button key={r} className={rate === r ? "on" : ""} onClick={() => setRate(r)}>{r * 100}%</button>)}
        </div>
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
              <button className={`pill ${m.mute ? "on" : ""}`} onClick={() => setM(t.id, { mute: !m.mute })} title="Mute">M</button>
              <button className={`pill ${m.solo ? "on accent" : ""}`} onClick={() => setM(t.id, { solo: !m.solo })} title="Solo">S</button>
              <a className="pill dl" href={t.url} download target="_blank" rel="noreferrer" aria-label={`Download ${t.name}`}>↓</a>
            </div>
          );
        })}
      </div>
    </div>
  );
}

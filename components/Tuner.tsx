"use client";
import { useEffect, useRef, useState } from "react";
import { midiToName, TUNINGS } from "@/lib/music";

/** Autocorrelation pitch detection (ACF2+). Returns Hz or -1. */
function detectPitch(buf: Float32Array, sr: number) {
  let rms = 0;
  for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i];
  if (Math.sqrt(rms / buf.length) < 0.008) return -1;
  let r1 = 0, r2 = buf.length - 1;
  const th = 0.2;
  for (let i = 0; i < buf.length / 2; i++) if (Math.abs(buf[i]) < th) { r1 = i; break; }
  for (let i = 1; i < buf.length / 2; i++) if (Math.abs(buf[buf.length - i]) < th) { r2 = buf.length - i; break; }
  const x = buf.slice(r1, r2);
  const n = x.length;
  const maxLag = Math.min(n, Math.ceil(sr / 50));
  const c = new Float32Array(maxLag);
  for (let lag = 0; lag < maxLag; lag++) {
    let s = 0;
    for (let i = 0; i < n - lag; i++) s += x[i] * x[i + lag];
    c[lag] = s;
  }
  let d = 0;
  while (d < maxLag - 1 && c[d] > c[d + 1]) d++;
  let maxV = -1, T = -1;
  for (let i = d; i < maxLag; i++) if (c[i] > maxV) { maxV = c[i]; T = i; }
  if (T <= 0 || T >= maxLag - 1) return -1;
  const a = c[T - 1], b = c[T], cc = c[T + 1];
  const den = 2 * (2 * b - a - cc);
  const shift = den ? (cc - a) / den : 0;
  return sr / (T + shift);
}

export default function Tuner({ suggested, songARef, onClose }: { suggested: string; songARef: number | null; onClose: () => void }) {
  const [tuningId, setTuningId] = useState(suggested);
  const [matchSong, setMatchSong] = useState(false);
  const [reading, setReading] = useState<{ midi: number; cents: number; hz: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [on, setOn] = useState(false);
  const stop = useRef<() => void>(() => {});
  const aRef = matchSong && songARef ? songARef : 440;
  const aRefRef = useRef(aRef);
  aRefRef.current = aRef;

  useEffect(() => setTuningId(suggested), [suggested]);
  useEffect(() => () => stop.current(), []);

  async function start() {
    setErr(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 4096;
      src.connect(an);
      const buf = new Float32Array(an.fftSize);
      let raf = 0;
      let smooth = 0;
      let tick = 0;
      const loop = () => {
        raf = requestAnimationFrame(loop);
        if (tick++ % 2) return;
        an.getFloatTimeDomainData(buf);
        const hz = detectPitch(buf, ctx.sampleRate);
        if (hz > 30 && hz < 1500) {
          const m = 69 + 12 * Math.log2(hz / aRefRef.current);
          smooth = smooth ? smooth * 0.7 + m * 0.3 : m;
          if (Math.abs(smooth - m) > 0.8) smooth = m;
          const midi = Math.round(smooth);
          setReading({ midi, cents: (smooth - midi) * 100, hz });
        }
      };
      loop();
      stop.current = () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); ctx.close(); setOn(false); };
      setOn(true);
    } catch {
      setErr("Microphone access was blocked.");
    }
  }

  const tuning = TUNINGS.find((t) => t.id === tuningId) ?? TUNINGS[0];
  const target = reading ? tuning.notes.reduce((best, n) => (Math.abs(n - reading.midi) < Math.abs(best - reading.midi) ? n : best), tuning.notes[0]) : null;
  const cents = reading ? reading.cents : 0;
  const inTune = reading && Math.abs(cents) < 5;

  return (
    <div className="tuner">
      <div className="row between">
        <h2>Tuner</h2>
        <button className="ghostbtn" onClick={() => { stop.current(); onClose(); }} aria-label="Close tuner">Close</button>
      </div>
      <div className="row gap wrap" style={{ margin: "8px 0 18px" }}>
        <select value={tuningId} onChange={(e) => setTuningId(e.target.value)}>
          {TUNINGS.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {songARef && Math.abs(songARef - 440) > 0.8 && (
          <label className="check">
            <input type="checkbox" checked={matchSong} onChange={(e) => setMatchSong(e.target.checked)} /> Match song (A={songARef.toFixed(1)})
          </label>
        )}
      </div>
      <div className="strings">
        {tuning.notes.map((n, i) => (
          <span key={i} className={target === n && reading && reading.midi === n ? (inTune ? "s ok" : "s near") : "s"}>{midiToName(n, tuning.id !== "standard" && tuning.id !== "dropd").replace(/\d/, "")}</span>
        ))}
      </div>
      <div className="meter">
        <div className="scale">{[-50, -25, 0, 25, 50].map((c) => <span key={c} style={{ left: `${50 + c}%` }} />)}</div>
        <div className={`needle ${inTune ? "ok" : ""}`} style={{ left: `${50 + Math.max(-50, Math.min(50, cents))}%`, opacity: reading ? 1 : 0.2 }} />
      </div>
      <div className="readout">
        <span className={`big ${inTune ? "accent" : ""}`}>{reading ? midiToName(reading.midi) : "—"}</span>
        <span className="muted mono">{reading ? `${cents > 0 ? "+" : ""}${cents.toFixed(0)}¢ · ${reading.hz.toFixed(1)} Hz` : `A = ${aRef.toFixed(1)} Hz`}</span>
      </div>
      {!on ? <button className="primary" onClick={start}>Start microphone</button> : <button className="ghostbtn" onClick={() => stop.current()}>Stop</button>}
      {err && <p className="error">{err}</p>}
    </div>
  );
}

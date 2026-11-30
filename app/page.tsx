"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { upload } from "@vercel/blob/client";
import type { Analysis, AnalyzeOpts } from "@/lib/dsp";
import {
  chordLabel, diatonicChords, keyName, noteName, suggestedProgressions, suggestTuning, TUNINGS, usesFlats, type Mode,
} from "@/lib/music";
import Player, { type Track } from "@/components/Player";
import Fretboard from "@/components/Fretboard";
import ChordDiagram from "@/components/ChordDiagram";
import Tuner from "@/components/Tuner";

type SepState = "idle" | "uploading" | "starting" | "processing" | "saving" | "done" | "error";
type Recent = { id: string; title: string; created: number; analysis: Analysis; stems: Record<string, string> };

const STEM_NAMES: Record<string, string> = { vocals: "Vocals", guitar: "Guitar", bass: "Bass", drums: "Drums", piano: "Keys", other: "Other" };
const RECENT_KEY = "woodshed:recent";

const loadRecents = (): Recent[] => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); } catch { return []; } };
const saveRecents = (r: Recent[]) => { try { localStorage.setItem(RECENT_KEY, JSON.stringify(r.slice(0, 12))); } catch {} };

function runAnalysis(samples: Float32Array, sr: number, opts: AnalyzeOpts | undefined, onProgress: (p: number, label: string) => void) {
  return new Promise<{ worker: Worker; result: Promise<Analysis> }>((resolveOuter) => {
    const w = new Worker(new URL("../lib/analysis.worker.ts", import.meta.url), { type: "module" });
    const result = new Promise<Analysis>((resolve, reject) => {
      w.onmessage = (e) => {
        if (e.data.type === "progress") onProgress(e.data.p, e.data.label);
        if (e.data.type === "done") { resolve(e.data.result); w.terminate(); }
        if (e.data.type === "error") { reject(new Error(e.data.message)); w.terminate(); }
      };
    });
    w.postMessage({ samples, sr, opts }, [samples.buffer]);
    resolveOuter({ worker: w, result });
  });
}

/** Decode one or more audio sources and mix them to mono at `sr`. */
async function decodeMono(sources: (ArrayBuffer | string)[], sr: number) {
  const ctx = new AudioContext();
  const bufs = await Promise.all(sources.map(async (src) => {
    const data = typeof src === "string" ? await (await fetch(src)).arrayBuffer() : src;
    return ctx.decodeAudioData(data);
  }));
  ctx.close();
  const dur = Math.max(...bufs.map((b) => b.duration));
  const off = new OfflineAudioContext(1, Math.ceil(dur * sr), sr);
  for (const b of bufs) { const n = off.createBufferSource(); n.buffer = b; n.connect(off.destination); n.start(); }
  return (await off.startRendering()).getChannelData(0).slice();
}

export default function Home() {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [mixUrl, setMixUrl] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [progress, setProgress] = useState<{ p: number; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyOverride, setKeyOverride] = useState<{ tonic: number; mode: Mode } | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [stems, setStems] = useState<Record<string, string> | null>(null);
  const [sep, setSep] = useState<SepState>("idle");
  const [sepProgress, setSepProgress] = useState<number | null>(null);
  const [sepError, setSepError] = useState<string | null>(null);
  const [sepEnabled, setSepEnabled] = useState<boolean | null>(null);
  const [tunerOpen, setTunerOpen] = useState(false);
  const [recents, setRecents] = useState<Recent[]>([]);
  const [drag, setDrag] = useState(false);
  const [refining, setRefining] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const runId = useRef(0);

  useEffect(() => {
    setRecents(loadRecents());
    fetch("/api/separate").then((r) => r.json()).then((j) => setSepEnabled(Boolean(j.enabled))).catch(() => setSepEnabled(false));
  }, []);

  const reset = () => {
    workerRef.current?.terminate();
    if (mixUrl) URL.revokeObjectURL(mixUrl);
    setAnalysis(null); setStems(null); setSep("idle"); setSepError(null); setSepProgress(null);
    setKeyOverride(null); setError(null); setProgress(null); setMixUrl(null); setFile(null);
  };

  const loadFile = useCallback(async (f: File) => {
    reset();
    const id = ++runId.current;
    setFile(f);
    setTitle(f.name.replace(/\.[^.]+$/, ""));
    setMixUrl(URL.createObjectURL(f));
    setProgress({ p: 0.01, label: "Decoding" });
    try {
      const sr = 22050;
      const samples = await decodeMono([await f.arrayBuffer()], sr);
      if (id !== runId.current) return;
      const { worker, result } = await runAnalysis(samples, sr, undefined, (p, label) => { if (id === runId.current) setProgress({ p, label }); });
      workerRef.current = worker;
      const a = await result;
      if (id !== runId.current) return;
      setAnalysis(a); setProgress(null);
    } catch (e) {
      if (id !== runId.current) return;
      setError(e instanceof Error && e.message && !/decode/i.test(e.message) ? e.message : "Couldn't read that file. Try an MP3, WAV, M4A or FLAC.");
      setProgress(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mixUrl]);

  const openRecent = (r: Recent) => {
    reset();
    runId.current++;
    setTitle(r.title);
    setAnalysis({ ...r.analysis, beats: r.analysis.beats ?? [] });
    setStems(r.stems);
    setSep("done");
  };

  /** Re-detect key & chords from the pitched stems only (no drums or vocals to confuse it). */
  async function refineFromStems(st: Record<string, string>, base: Analysis): Promise<Analysis> {
    const urls = ["guitar", "bass", "piano", "other"].map((k) => st[k]).filter(Boolean);
    if (!urls.length) return base;
    const id = runId.current;
    setRefining(true);
    try {
      const sr = 22050;
      const samples = await decodeMono(urls, sr);
      const { result } = await runAnalysis(samples, sr, { beats: base.beats, bpm: base.bpm }, () => {});
      const r = await result;
      const refined: Analysis = { ...r, bpm: base.bpm, beats: base.beats, cents: base.cents, aRef: base.aRef, duration: base.duration };
      if (id === runId.current) setAnalysis(refined);
      return refined;
    } catch {
      return base;
    } finally {
      if (id === runId.current) setRefining(false);
    }
  }

  async function separate() {
    if (!file || !analysis) return;
    setSepError(null);
    try {
      setSep("uploading"); setSepProgress(0);
      const blob = await upload(`uploads/${file.name.replace(/[^\w.\-]+/g, "_")}`, file, {
        access: "public",
        handleUploadUrl: "/api/upload",
        onUploadProgress: ({ percentage }) => setSepProgress(percentage / 100),
      });
      setSep("starting"); setSepProgress(null);
      const start = await fetch("/api/separate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ audioUrl: blob.url }) });
      const sj = await start.json();
      if (!start.ok) throw new Error(sj.error || "Could not start separation");
      const predId: string = sj.id;
      setSep("processing");
      for (;;) {
        await new Promise((r) => setTimeout(r, 3000));
        const res = await fetch(`/api/separate/${predId}`);
        const j = await res.json();
        if (j.status === "succeeded" && j.stems) {
          setStems(j.stems); setSep("done"); setSepProgress(null);
          const refined = await refineFromStems(j.stems, analysis);
          const entry: Recent = { id: predId, title, created: Date.now(), analysis: refined, stems: j.stems };
          const next = [entry, ...loadRecents().filter((r) => r.id !== predId)];
          saveRecents(next); setRecents(next);
          return;
        }
        if (j.status === "failed" || j.status === "canceled" || !res.ok) throw new Error(j.error || "Separation failed");
        if (j.status === "processing" && j.progress != null) { setSepProgress(j.progress); if (j.progress >= 1) setSep("saving"); }
      }
    } catch (e) {
      setSep("error"); setSepError((e as Error).message);
    }
  }

  const key = keyOverride ?? (analysis ? { tonic: analysis.key.tonic, mode: analysis.key.mode } : null);
  const flats = key ? usesFlats(key.tonic, key.mode) : false;
  const tuning = analysis ? suggestTuning(analysis.lowestNote) : null;
  const tuningName = tuning ? TUNINGS.find((t) => t.id === tuning.id)?.name : null;

  const tracks: Track[] = useMemo(() => {
    const t: Track[] = [];
    if (stems) for (const [k, url] of Object.entries(stems)) t.push({ id: k, name: STEM_NAMES[k] ?? k, url });
    if (mixUrl) t.unshift({ id: "mix", name: "Original", url: mixUrl });
    return t;
  }, [stems, mixUrl]);

  const songChords = useMemo(() => {
    if (!analysis) return [];
    const dur = new Map<string, { root: number; quality: "maj" | "min"; t: number }>();
    for (const c of analysis.chords) {
      if (c.quality === "N") continue;
      const k = `${c.root}${c.quality}`;
      const e = dur.get(k) ?? { root: c.root, quality: c.quality, t: 0 };
      e.t += c.end - c.start;
      dur.set(k, e);
    }
    return [...dur.values()].sort((a, b) => b.t - a.t).slice(0, 8);
  }, [analysis]);

  const centsTxt = analysis ? `${analysis.cents >= 0 ? "+" : ""}${analysis.cents.toFixed(0)}¢` : "";

  return (
    <main
      className={drag ? "drag" : ""}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }}
      onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) loadFile(f); }}
    >
      <header className="top">
        <button className="wordmark" onClick={() => { reset(); setTitle(""); }}>woodshed</button>
        <nav className="row gap">
          {title && <button className="ghostbtn" onClick={() => inputRef.current?.click()}>New song</button>}
          <button className={`ghostbtn ${tunerOpen ? "on" : ""}`} onClick={() => setTunerOpen((o) => !o)}>Tuner</button>
        </nav>
      </header>
      <input ref={inputRef} type="file" accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg,.aac" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) loadFile(f); e.target.value = ""; }} />

      {tunerOpen && (
        <section className="panel">
          <Tuner suggested={tuning?.id ?? "standard"} songARef={analysis?.aRef ?? null} onClose={() => setTunerOpen(false)} />
        </section>
      )}

      {!title && (
        <section className="hero">
          <button className="drop" onClick={() => inputRef.current?.click()}>
            <span className="dropmain">Drop a song</span>
            <span className="muted">or click to choose · MP3, WAV, M4A, FLAC</span>
          </button>
          <p className="muted small center">Key, tempo, chords, tuning and solo positions are worked out in your browser. Stems are split with Demucs.</p>
          {recents.length > 0 && (
            <div className="recents">
              <h3 className="tiny">Recent</h3>
              {recents.map((r) => (
                <button key={r.id} className="recent" onClick={() => openRecent(r)}>
                  <span>{r.title}</span>
                  <span className="muted mono">{keyName(r.analysis.key.tonic, r.analysis.key.mode)} · {r.analysis.bpm}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {title && (
        <>
          <section className="songhead">
            <h1>{title}</h1>
            {progress && (
              <div className="progress"><div style={{ width: `${progress.p * 100}%` }} /><span className="tiny">{progress.label}…</span></div>
            )}
            {error && <p className="error">{error}</p>}
          </section>

          {analysis && key && (
            <>
              <section className="stats">
                <div className="stat keystat">
                  <span className="tiny">Key</span>
                  <button className="statval link" onClick={() => setKeyOpen((o) => !o)}>{keyName(key.tonic, key.mode)}</button>
                  {keyOpen && (
                    <div className="keypick">
                      <div className="row gap wrap">
                        {analysis.keyCandidates.slice(0, 4).map((k) => (
                          <button key={`${k.tonic}${k.mode}`} className={`pill wide ${k.tonic === key.tonic && k.mode === key.mode ? "on" : ""}`}
                            onClick={() => { setKeyOverride({ tonic: k.tonic, mode: k.mode }); setKeyOpen(false); }}>{keyName(k.tonic, k.mode)}</button>
                        ))}
                      </div>
                      <div className="row gap" style={{ marginTop: 10 }}>
                        <select value={key.tonic} onChange={(e) => setKeyOverride({ tonic: Number(e.target.value), mode: key.mode })}>
                          {Array.from({ length: 12 }, (_, i) => <option key={i} value={i}>{noteName(i, usesFlats(i, key.mode))}</option>)}
                        </select>
                        <select value={key.mode} onChange={(e) => setKeyOverride({ tonic: key.tonic, mode: e.target.value as Mode })}>
                          <option value="major">major</option><option value="minor">minor</option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>
                <div className="stat"><span className="tiny">Tempo</span><span className="statval">{analysis.bpm}<small> bpm</small></span></div>
                <div className="stat"><span className="tiny">Tuning</span><span className="statval sm">{tuningName}</span><span className="muted small">{tuning?.reason}</span></div>
                <div className="stat"><span className="tiny">Pitch</span><span className="statval sm">A = {analysis.aRef.toFixed(1)}</span><span className="muted small">{Math.abs(analysis.cents) < 5 ? "Concert pitch" : `${centsTxt} from A440`}</span></div>
              </section>

              <section className="block">
                <div className="row between blockhead">
                  <h2>Play along</h2>
                  {!stems && (
                    sepEnabled === false ? (
                      <span className="muted small">Stem separation isn&apos;t configured on this deployment.</span>
                    ) : (
                      <button className="primary" disabled={!file || (sep !== "idle" && sep !== "error")} onClick={separate}>
                        {sep === "idle" || sep === "error" ? "Separate stems" :
                          sep === "uploading" ? `Uploading ${Math.round((sepProgress ?? 0) * 100)}%` :
                          sep === "starting" ? "Starting…" :
                          sep === "saving" ? "Saving stems…" :
                          sepProgress != null ? `Separating ${Math.round(sepProgress * 100)}%` : "Separating…"}
                      </button>
                    )
                  )}
                </div>
                {sep === "processing" && <p className="muted small">Splitting into vocals, guitar, bass, drums, keys and other. Usually 1–3 minutes — the first run can take longer while the model warms up.</p>}
                {sepError && <p className="error">{sepError}</p>}
                {refining && <p className="muted small"><span className="pulse" /> Re-reading chords from the guitar, bass and keys stems…</p>}
                {tracks.length > 0 && <Player tracks={tracks} chords={analysis.chords} beats={analysis.beats ?? []} flats={flats} duration={analysis.duration} />}
              </section>

              <section className="block">
                <div className="blockhead"><h2>Solo</h2></div>
                <Fretboard tonic={key.tonic} mode={key.mode} />
              </section>

              <section className="block">
                <div className="blockhead"><h2>Chords</h2></div>
                {songChords.length > 0 && (
                  <>
                    <h3 className="tiny">Heard in this song</h3>
                    <div className="chords">
                      {songChords.map((c) => <ChordDiagram key={`${c.root}${c.quality}`} root={c.root} quality={c.quality} flats={flats} sub={`${Math.round(c.t)}s`} />)}
                    </div>
                  </>
                )}
                <h3 className="tiny">In the key of {keyName(key.tonic, key.mode)}</h3>
                <div className="chords">
                  {diatonicChords(key.tonic, key.mode).map((c) => <ChordDiagram key={c.roman} root={c.root} quality={c.quality} flats={flats} sub={c.roman} />)}
                </div>
                <h3 className="tiny">Progressions to jam on</h3>
                <div className="progs">
                  {suggestedProgressions(key.tonic, key.mode).map((p) => (
                    <div key={p.name} className="prog">
                      <span className="mono muted">{p.name}</span>
                      <span>{p.chords.map((c) => chordLabel(c.root, c.quality, flats)).join("  ·  ")}</span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </>
      )}

      <footer className="foot muted small">Detection is automatic and can be wrong — tap the key to change it.</footer>
    </main>
  );
}

// Audio analysis: tuning offset, key, chords, tempo and lowest bass note.
// Pure TypeScript so it runs in a Web Worker (and in Node for tests).

import { diatonicChords, mod12, type Mode } from "./music.ts";

export type ChordSeg = { start: number; end: number; root: number; quality: "maj" | "min" | "N" };
export type KeyCandidate = { tonic: number; mode: Mode; score: number };
export type Analysis = {
  duration: number;
  key: KeyCandidate;
  keyCandidates: KeyCandidate[];
  bpm: number;
  cents: number; // deviation from A440 in cents
  aRef: number;
  lowestNote: number | null; // MIDI
  chords: ChordSeg[];
};

// ---------- FFT ----------
export class FFT {
  n: number;
  rev: Uint32Array;
  cos: Float64Array;
  sin: Float64Array;
  constructor(n: number) {
    this.n = n;
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
  }
  transform(re: Float64Array, im: Float64Array) {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const l = i + j + half;
          const tre = re[l] * this.cos[k] + im[l] * this.sin[k];
          const tim = -re[l] * this.sin[k] + im[l] * this.cos[k];
          re[l] = re[i + j] - tre;
          im[l] = im[i + j] - tim;
          re[i + j] += tre;
          im[i + j] += tim;
        }
      }
    }
  }
}

function hann(n: number) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

/** Magnitude spectrogram, keeping only bins below maxBin. */
function stft(x: Float32Array, n: number, hop: number, maxBin: number) {
  const fft = new FFT(n);
  const win = hann(n);
  const frames: Float32Array[] = [];
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let start = 0; start + n <= x.length; start += hop) {
    for (let i = 0; i < n; i++) { re[i] = x[start + i] * win[i]; im[i] = 0; }
    fft.transform(re, im);
    const mag = new Float32Array(maxBin);
    for (let k = 0; k < maxBin; k++) mag[k] = Math.hypot(re[k], im[k]);
    frames.push(mag);
  }
  return frames;
}

// ---------- Tuning ----------
function estimateTuning(spec: Float32Array[], sr: number, n: number) {
  let C = 0, S = 0;
  const kLo = Math.ceil((80 * n) / sr), kHi = Math.min(Math.floor((1500 * n) / sr), spec[0]?.length - 2 || 0);
  for (const mag of spec) {
    let max = 0;
    for (let k = kLo; k <= kHi; k++) if (mag[k] > max) max = mag[k];
    if (max <= 1e-6) continue;
    for (let k = kLo; k <= kHi; k++) {
      const b = mag[k];
      if (b < 0.2 * max || b < mag[k - 1] || b < mag[k + 1]) continue;
      const a = mag[k - 1], c = mag[k + 1];
      const denom = a - 2 * b + c;
      const p = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
      const f = ((k + p) * sr) / n;
      const midi = 69 + 12 * Math.log2(f / 440);
      const dev = midi - Math.round(midi);
      C += b * Math.cos(2 * Math.PI * dev);
      S += b * Math.sin(2 * Math.PI * dev);
    }
  }
  const semis = Math.atan2(S, C) / (2 * Math.PI);
  return semis * 100; // cents
}

// ---------- Chroma ----------
function chromagram(spec: Float32Array[], sr: number, n: number, ref: number, fLo: number, fHi: number) {
  const nb = spec[0]?.length ?? 0;
  const map: { k: number; pc: number; w: number }[] = [];
  for (let k = 1; k < nb; k++) {
    const f = (k * sr) / n;
    if (f < fLo || f > fHi) continue;
    const midi = 69 + 12 * Math.log2(f / ref);
    const r = Math.round(midi);
    const d = Math.abs(midi - r);
    const w = Math.cos(Math.PI * d) ** 2;
    map.push({ k, pc: mod12(r), w });
  }
  // Global scale for log compression
  let gmax = 1e-9;
  for (const mag of spec) for (const m of map) if (mag[m.k] > gmax) gmax = mag[m.k];
  const out: Float64Array[] = [];
  const energy: number[] = [];
  for (const mag of spec) {
    const c = new Float64Array(12);
    let e = 0;
    for (const m of map) {
      const v = Math.log1p((1000 * mag[m.k]) / gmax);
      c[m.pc] += v * m.w;
      e += mag[m.k] * mag[m.k];
    }
    out.push(c);
    energy.push(e);
  }
  return { chroma: out, energy };
}

// ---------- Key ----------
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a: ArrayLike<number>, b: ArrayLike<number>) {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return num / Math.sqrt(da * db || 1);
}

export function detectKey(profile: ArrayLike<number>): KeyCandidate[] {
  const out: KeyCandidate[] = [];
  for (let t = 0; t < 12; t++) {
    const rot = (p: number[]) => Array.from({ length: 12 }, (_, i) => p[mod12(i - t)]);
    out.push({ tonic: t, mode: "major", score: pearson(profile, rot(KK_MAJOR)) });
    out.push({ tonic: t, mode: "minor", score: pearson(profile, rot(KK_MINOR)) });
  }
  return out.sort((a, b) => b.score - a.score);
}

// ---------- Chords ----------
function detectChords(
  chroma: Float64Array[],
  bass: Float64Array[],
  energy: number[],
  hopSec: number,
  key: KeyCandidate,
): ChordSeg[] {
  const T = chroma.length;
  if (!T) return [];
  // Smooth chroma over ~0.6 s
  const W = Math.max(1, Math.round(0.3 / hopSec));
  const smooth: Float64Array[] = [];
  for (let t = 0; t < T; t++) {
    const c = new Float64Array(12);
    for (let u = Math.max(0, t - W); u <= Math.min(T - 1, t + W); u++) for (let i = 0; i < 12; i++) c[i] += chroma[u][i];
    smooth.push(c);
  }
  const sortedE = [...energy].sort((a, b) => a - b);
  const silence = sortedE[Math.floor(sortedE.length * 0.5)] * 0.02;

  const diatonic = new Set(diatonicChords(key.tonic, key.mode).map((d) => `${d.root}${d.quality}`));
  // 24 triads + N
  const states: { root: number; q: "maj" | "min" | "N"; tpl: number[] }[] = [];
  for (let r = 0; r < 12; r++) {
    for (const q of ["maj", "min"] as const) {
      const tpl = new Array(12).fill(0);
      tpl[r] = 1.2;
      tpl[mod12(r + (q === "maj" ? 4 : 3))] = 1;
      tpl[mod12(r + 7)] = 1;
      states.push({ root: r, q, tpl });
    }
  }
  states.push({ root: -1, q: "N", tpl: [] });
  const S = states.length;
  const emit = (t: number) => {
    const c = smooth[t];
    let norm = 0;
    for (let i = 0; i < 12; i++) norm += c[i] * c[i];
    norm = Math.sqrt(norm) || 1;
    const b = bass[t];
    let bmax = 1e-9;
    for (let i = 0; i < 12; i++) if (b[i] > bmax) bmax = b[i];
    const out = new Float64Array(S);
    for (let s = 0; s < S - 1; s++) {
      const st = states[s];
      let dot = 0, tn = 0;
      for (let i = 0; i < 12; i++) { dot += c[i] * st.tpl[i]; tn += st.tpl[i] * st.tpl[i]; }
      let v = dot / (norm * Math.sqrt(tn));
      v += 0.12 * (b[st.root] / bmax);
      if (diatonic.has(`${st.root}${st.q}`)) v += 0.04;
      out[s] = v;
    }
    out[S - 1] = energy[t] < silence ? 2 : 0.45;
    return out;
  };

  const penalty = 0.18;
  let dp = emit(0);
  const back: Uint8Array[] = [];
  for (let t = 1; t < T; t++) {
    let best = 0;
    for (let s = 1; s < S; s++) if (dp[s] > dp[best]) best = s;
    const e = emit(t);
    const nd = new Float64Array(S);
    const bp = new Uint8Array(S);
    for (let s = 0; s < S; s++) {
      const stay = dp[s];
      const sw = dp[best] - penalty;
      if (stay >= sw) { nd[s] = stay + e[s]; bp[s] = s; } else { nd[s] = sw + e[s]; bp[s] = best; }
    }
    back.push(bp);
    dp = nd;
  }
  let s = 0;
  for (let i = 1; i < S; i++) if (dp[i] > dp[s]) s = i;
  const path = new Array(T);
  path[T - 1] = s;
  for (let t = T - 1; t > 0; t--) { s = back[t - 1][s]; path[t - 1] = s; }

  // Segments
  let segs: ChordSeg[] = [];
  let start = 0;
  for (let t = 1; t <= T; t++) {
    if (t === T || path[t] !== path[start]) {
      const st = states[path[start]];
      segs.push({ start: start * hopSec, end: t * hopSec, root: st.root, quality: st.q });
      start = t;
    }
  }
  // Merge very short segments into the previous one
  const merged: ChordSeg[] = [];
  for (const seg of segs) {
    const prev = merged[merged.length - 1];
    if (prev && seg.end - seg.start < 0.5) { prev.end = seg.end; continue; }
    if (prev && prev.root === seg.root && prev.quality === seg.quality) { prev.end = seg.end; continue; }
    merged.push({ ...seg });
  }
  segs = merged;
  return segs;
}

// ---------- Tempo ----------
function detectTempo(x: Float32Array, sr: number) {
  const n = 1024, hop = 512;
  const spec = stft(x, n, hop, n / 2);
  const onset: number[] = [0];
  for (let t = 1; t < spec.length; t++) {
    let f = 0;
    const a = spec[t], b = spec[t - 1];
    for (let k = 1; k < a.length; k++) {
      const d = Math.log1p(100 * a[k]) - Math.log1p(100 * b[k]);
      if (d > 0) f += d;
    }
    onset.push(f);
  }
  // Remove local mean
  const L = onset.length;
  const o = new Float64Array(L);
  const M = 16;
  for (let t = 0; t < L; t++) {
    let s = 0, c = 0;
    for (let u = Math.max(0, t - M); u <= Math.min(L - 1, t + M); u++) { s += onset[u]; c++; }
    o[t] = Math.max(0, onset[t] - s / c);
  }
  const fps = sr / hop;
  const minLag = Math.floor((fps * 60) / 200), maxLag = Math.ceil((fps * 60) / 60);
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let t = lag; t < L; t++) s += o[t] * o[t - lag];
    ac[lag] = s / (L - lag);
  }
  let bestLag = minLag, bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.8) ** 2);
    // reward agreement with the double-period too
    const dbl = lag * 2 <= maxLag + 1 ? ac[lag * 2] : 0;
    const score = (ac[lag] + 0.5 * dbl) * w;
    if (score > bestScore) { bestScore = score; bestLag = lag; }
  }
  const a = ac[bestLag - 1], b = ac[bestLag], c = ac[bestLag + 1];
  const den = a - 2 * b + c;
  const p = den !== 0 ? (0.5 * (a - c)) / den : 0;
  const lag = bestLag + Math.max(-0.5, Math.min(0.5, p));
  return Math.round((60 * fps) / lag);
}

// ---------- Low end ----------
function lowpass(x: Float32Array, sr: number, fc: number) {
  // RBJ biquad, applied twice
  const w0 = (2 * Math.PI * fc) / sr, q = Math.SQRT1_2;
  const alpha = Math.sin(w0) / (2 * q), cw = Math.cos(w0);
  const b0 = (1 - cw) / 2, b1 = 1 - cw, b2 = (1 - cw) / 2, a0 = 1 + alpha, a1 = -2 * cw, a2 = 1 - alpha;
  let y: Float32Array = x;
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float32Array(y.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < y.length; i++) {
      const v = (b0 * y[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
      x2 = x1; x1 = y[i]; y2 = y1; y1 = v; out[i] = v;
    }
    y = out;
  }
  return y;
}

function lowestBassNote(x: Float32Array, sr: number, ref: number) {
  const D = 4;
  const lp = lowpass(x, sr, 300);
  const dsr = sr / D;
  const y = new Float32Array(Math.floor(lp.length / D));
  for (let i = 0; i < y.length; i++) y[i] = lp[i * D];
  const n = 4096;
  const maxBin = Math.ceil((200 * n) / dsr) + 2;
  const spec = stft(y, n, 1024, maxBin);
  const kLo = Math.floor((30 * n) / dsr), kHi = Math.ceil((180 * n) / dsr);
  let gmax = 0;
  for (const m of spec) for (let k = kLo; k <= kHi; k++) if (m[k] > gmax) gmax = m[k];
  if (gmax <= 0) return null;
  const counts = new Map<number, number>();
  let voiced = 0;
  for (const m of spec) {
    let best = -1, bv = 0;
    for (let k = kLo; k <= kHi; k++) if (m[k] > bv && m[k] >= m[k - 1] && m[k] >= m[k + 1]) { bv = m[k]; best = k; }
    if (best < 0 || bv < 0.15 * gmax) continue;
    // Prefer a sub-harmonic if it's reasonably strong (fundamental may be weaker than 2nd harmonic)
    const half = Math.round(best / 2);
    if (half >= kLo && m[half] > 0.5 * bv) best = half;
    const a = m[best - 1], b = m[best], c = m[best + 1];
    const den = a - 2 * b + c;
    const p = den !== 0 ? (0.5 * (a - c)) / den : 0;
    const f = ((best + p) * dsr) / n;
    const midi = Math.round(69 + 12 * Math.log2(f / ref));
    counts.set(midi, (counts.get(midi) ?? 0) + 1);
    voiced++;
  }
  if (voiced < 10) return null;
  const notes = [...counts.entries()].sort((a, b) => a[0] - b[0]);
  const maxCount = Math.max(...notes.map((n) => n[1]));
  for (const [midi, c] of notes) if (c / voiced >= 0.05 && c >= 0.2 * maxCount) return midi;
  return null;
}

// ---------- Main ----------
export function analyze(x: Float32Array, sr: number, progress?: (p: number, label: string) => void): Analysis {
  const duration = x.length / sr;
  const N = 8192, hop = 2048;
  const maxBin = Math.ceil((2200 * N) / sr);
  progress?.(0.05, "Spectrum");
  const spec = stft(x, N, hop, maxBin);
  progress?.(0.35, "Tuning");
  const cents = estimateTuning(spec, sr, N);
  const aRef = 440 * Math.pow(2, cents / 1200);
  progress?.(0.45, "Key");
  const treble = chromagram(spec, sr, N, aRef, 110, 2000);
  const bass = chromagram(spec, sr, N, aRef, 40, 220);
  const profile = new Float64Array(12);
  const sortedE = [...treble.energy].sort((a, b) => a - b);
  const gate = sortedE[Math.floor(sortedE.length * 0.2)] ?? 0;
  for (let t = 0; t < treble.chroma.length; t++) {
    if (treble.energy[t] < gate) continue;
    const c = treble.chroma[t], b = bass.chroma[t];
    let sc = 0, sb = 0;
    for (let i = 0; i < 12; i++) { sc += c[i]; sb += b[i]; }
    for (let i = 0; i < 12; i++) profile[i] += c[i] / (sc || 1) + (0.5 * b[i]) / (sb || 1);
  }
  let keyCandidates = detectKey(profile);
  progress?.(0.6, "Chords");
  let chords = detectChords(treble.chroma, bass.chroma, treble.energy, hop / sr, keyCandidates[0]);
  // Relative major/minor share the same notes: break the tie with how much the
  // tonic chord is played and whether the song starts or ends on it.
  const top = keyCandidates[0];
  const relTonic = top.mode === "major" ? mod12(top.tonic + 9) : mod12(top.tonic + 3);
  const relMode: Mode = top.mode === "major" ? "minor" : "major";
  const rel = keyCandidates.find((k) => k.tonic === relTonic && k.mode === relMode);
  if (rel && top.score - rel.score < 0.3) {
    const tonicWeight = (k: KeyCandidate) => {
      const q = k.mode === "major" ? "maj" : "min";
      const played = chords.filter((c) => c.quality !== "N");
      let w = 0;
      for (const c of played) if (c.root === k.tonic && c.quality === q) w += c.end - c.start;
      w /= duration || 1;
      if (played[0]?.root === k.tonic && played[0]?.quality === q) w += 0.1;
      const last = played[played.length - 1];
      if (last?.root === k.tonic && last?.quality === q) w += 0.1;
      return w;
    };
    if (tonicWeight(rel) > tonicWeight(top) + 0.05) {
      keyCandidates = [rel, ...keyCandidates.filter((k) => k !== rel)];
      chords = detectChords(treble.chroma, bass.chroma, treble.energy, hop / sr, rel);
    }
  }
  const key = keyCandidates[0];
  progress?.(0.75, "Tempo");
  const bpm = detectTempo(x, sr);
  progress?.(0.9, "Low end");
  const lowestNote = lowestBassNote(x, sr, aRef);
  progress?.(1, "Done");
  return { duration, key, keyCandidates: keyCandidates.slice(0, 5), bpm, cents, aRef, lowestNote, chords };
}

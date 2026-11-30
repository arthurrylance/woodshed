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
  beats: number[]; // beat times in seconds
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

/**
 * Harmonic-salience chroma: each semitone pitch scores the peaks at its first few
 * harmonics. Overtones then reinforce their fundamental instead of masquerading as
 * other notes (e.g. the D overtone of a G in a C power chord).
 */
function salienceChroma(spec: Float32Array[], sr: number, n: number, ref: number, mLo: number, mHi: number) {
  const nb = spec[0]?.length ?? 0;
  const binOf = (f: number) => (f * n) / sr;
  const H = 5, hw = [1, 0.8, 0.64, 0.51, 0.41];
  // For each pitch & harmonic, the bin window covering +/- 0.35 semitone
  const win: { m: number; h: number; lo: number; hi: number }[] = [];
  for (let m = mLo; m <= mHi; m++) {
    const f0 = ref * Math.pow(2, (m - 69) / 12);
    for (let h = 1; h <= H; h++) {
      const f = f0 * h;
      const lo = Math.max(1, Math.floor(binOf(f * Math.pow(2, -0.35 / 12))));
      const hi = Math.min(nb - 1, Math.ceil(binOf(f * Math.pow(2, 0.35 / 12))));
      if (lo >= nb - 1) continue;
      win.push({ m, h, lo, hi });
    }
  }
  let gmax = 1e-9;
  for (const mag of spec) for (let k = 0; k < nb; k++) if (mag[k] > gmax) gmax = mag[k];
  const out: Float64Array[] = [];
  const energy: number[] = [];
  const sal = new Float64Array(mHi + 1);
  for (const mag of spec) {
    sal.fill(0);
    for (const w of win) {
      let pk = 0;
      for (let k = w.lo; k <= w.hi; k++) if (mag[k] > pk) pk = mag[k];
      sal[w.m] += hw[w.h - 1] * Math.log1p((1000 * pk) / gmax);
    }
    // keep only local maxima across pitch, so a strong note doesn't bleed into neighbours
    const c = new Float64Array(12);
    for (let m = mLo; m <= mHi; m++) {
      const v = sal[m];
      if (v <= 0) continue;
      if ((m > mLo && sal[m - 1] > v) || (m < mHi && sal[m + 1] > v)) continue;
      c[mod12(m)] += v;
    }
    let e = 0;
    for (let k = 0; k < nb; k++) e += mag[k] * mag[k];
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
type ChordState = { root: number; q: "maj" | "min" | "N"; tpl: number[] };
const CHORD_STATES: ChordState[] = (() => {
  const st: ChordState[] = [];
  for (let r = 0; r < 12; r++) {
    for (const q of ["maj", "min"] as const) {
      const tpl = new Array(12).fill(0);
      tpl[r] = 1.2;
      tpl[mod12(r + (q === "maj" ? 4 : 3))] = 1;
      tpl[mod12(r + 7)] = 1;
      st.push({ root: r, q, tpl });
    }
  }
  st.push({ root: -1, q: "N", tpl: [] });
  return st;
})();

/** Average frame vectors whose centre time falls inside each [b_k, b_k+1) interval. */
function syncToGrid(frames: Float64Array[], frameTime: (i: number) => number, grid: number[]) {
  const out: Float64Array[] = [];
  let i = 0;
  for (let k = 0; k < grid.length - 1; k++) {
    const v = new Float64Array(12);
    let n = 0;
    while (i < frames.length && frameTime(i) < grid[k]) i++;
    let j = i;
    while (j < frames.length && frameTime(j) < grid[k + 1]) { for (let p = 0; p < 12; p++) v[p] += frames[j][p]; n++; j++; }
    if (n === 0) {
      // interval shorter than a hop: take the nearest frame
      const near = Math.min(frames.length - 1, Math.max(0, i));
      if (frames[near]) for (let p = 0; p < 12; p++) v[p] = frames[near][p];
    } else for (let p = 0; p < 12; p++) v[p] /= n;
    out.push(v);
  }
  return out;
}

/**
 * Beat-synchronous chord recognition: one decision per beat, Viterbi-smoothed,
 * with a bass-root bonus and a small preference for chords in the key.
 */
function detectChords(
  treble: Float64Array[],
  bass: Float64Array[],
  energy: Float64Array[],
  frameTime: (i: number) => number,
  grid: number[],
  key: KeyCandidate,
): ChordSeg[] {
  if (grid.length < 2 || !treble.length) return [];
  const tb = syncToGrid(treble, frameTime, grid);
  const bb = syncToGrid(bass, frameTime, grid);
  const eb = syncToGrid(energy, frameTime, grid).map((v) => v[0]);
  const sortedE = [...eb].sort((a, b) => a - b);
  const silence = (sortedE[Math.floor(sortedE.length * 0.5)] ?? 0) * 0.03;
  const diatonic = new Set(diatonicChords(key.tonic, key.mode).map((d) => `${d.root}${d.quality}`));
  const S = CHORD_STATES.length;
  const T = tb.length;

  const emit = (t: number) => {
    const c = tb[t];
    // subtract the mean to emphasise peaks, then normalise
    let mean = 0;
    for (let i = 0; i < 12; i++) mean += c[i];
    mean /= 12;
    const cc = new Float64Array(12);
    let norm = 0;
    for (let i = 0; i < 12; i++) { cc[i] = Math.max(0, c[i] - 0.5 * mean); norm += cc[i] * cc[i]; }
    norm = Math.sqrt(norm) || 1;
    const b = bb[t];
    let bmax = 1e-9, bsum = 0;
    for (let i = 0; i < 12; i++) { if (b[i] > bmax) bmax = b[i]; bsum += b[i]; }
    const bassClear = bmax / (bsum / 12 || 1) > 1.6; // a clear bass note is present
    const out = new Float64Array(S);
    for (let s = 0; s < S - 1; s++) {
      const st = CHORD_STATES[s];
      let dot = 0, tn = 0;
      for (let i = 0; i < 12; i++) { dot += cc[i] * st.tpl[i]; tn += st.tpl[i] * st.tpl[i]; }
      let v = dot / (norm * Math.sqrt(tn));
      if (bassClear) v += 0.18 * (b[st.root] / bmax) - 0.06;
      out[s] = v;
    }
    // Power chords (root + fifth, weak third): major vs minor is undefined in the audio,
    // so score both equally and let the key decide.
    for (let r = 0; r < 12; r++) {
      const third = Math.max(cc[mod12(r + 3)], cc[mod12(r + 4)]);
      const frame = Math.min(cc[r], cc[mod12(r + 7)]);
      if (frame > 0 && third < 0.45 * Math.max(cc[r], cc[mod12(r + 7)])) {
        const v = Math.max(out[2 * r], out[2 * r + 1]);
        out[2 * r] = v; out[2 * r + 1] = v;
      }
    }
    for (let s = 0; s < S - 1; s++) if (diatonic.has(`${CHORD_STATES[s].root}${CHORD_STATES[s].q}`)) out[s] += 0.05;
    out[S - 1] = eb[t] < silence ? 3 : 0.35;
    return out;
  };

  const penalty = 0.12;
  let dp = emit(0);
  const back: Uint8Array[] = [];
  for (let t = 1; t < T; t++) {
    let best = 0;
    for (let s = 1; s < S; s++) if (dp[s] > dp[best]) best = s;
    const e = emit(t);
    const nd = new Float64Array(S);
    const bp = new Uint8Array(S);
    for (let s = 0; s < S; s++) {
      const stay = dp[s], sw = dp[best] - penalty;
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

  const segs: ChordSeg[] = [];
  for (let t = 0; t < T; t++) {
    const st = CHORD_STATES[path[t]];
    const prev = segs[segs.length - 1];
    if (prev && prev.root === st.root && prev.quality === st.q) prev.end = grid[t + 1];
    else segs.push({ start: grid[t], end: grid[t + 1], root: st.root, quality: st.q });
  }
  return segs;
}

/** Score how well a key explains the detected chords (time in key, tonic emphasis). */
function keyFit(k: KeyCandidate, chords: ChordSeg[]) {
  const dia = new Set(diatonicChords(k.tonic, k.mode).map((d) => `${d.root}${d.quality}`));
  const played = chords.filter((c) => c.quality !== "N");
  const total = played.reduce((a, c) => a + c.end - c.start, 0) || 1;
  const q = k.mode === "major" ? "maj" : "min";
  let inKey = 0, tonic = 0;
  for (const c of played) {
    const d = c.end - c.start;
    // power chords make maj/min unreliable: count the root as in-key if either quality is diatonic
    if (dia.has(`${c.root}${c.quality}`) || dia.has(`${c.root}${c.quality === "maj" ? "min" : "maj"}`)) inKey += d;
    if (c.root === k.tonic && c.quality === q) tonic += d;
  }
  let w = 2 * (inKey / total) + 0.6 * (tonic / total);
  if (played[0]?.root === k.tonic) w += 0.05;
  const last = played[played.length - 1];
  if (last?.root === k.tonic) w += 0.08;
  return w;
}

// ---------- Tempo & beats ----------
function onsetEnvelope(x: Float32Array, sr: number) {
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
  const L = onset.length;
  const o = new Float64Array(L);
  const M = 16;
  for (let t = 0; t < L; t++) {
    let s = 0, c = 0;
    for (let u = Math.max(0, t - M); u <= Math.min(L - 1, t + M); u++) { s += onset[u]; c++; }
    o[t] = Math.max(0, onset[t] - s / c);
  }
  // frame t is centred at (t*hop + n/2)/sr
  return { o, fps: sr / hop, offset: n / 2 / sr };
}

function estimateTempo(o: Float64Array, fps: number) {
  const L = o.length;
  const minLag = Math.floor((fps * 60) / 200), maxLag = Math.ceil((fps * 60) / 60);
  const ac = new Float64Array(maxLag * 2 + 2);
  for (let lag = minLag - 1; lag <= Math.min(maxLag * 2 + 1, L - 1); lag++) {
    let s = 0;
    for (let t = lag; t < L; t++) s += o[t] * o[t - lag];
    ac[lag] = s / (L - lag);
  }
  let bestLag = minLag, bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.8) ** 2);
    const score = ac[lag] * w;
    if (score > bestScore) { bestScore = score; bestLag = lag; }
  }
  // Prefer the faster metrical level when it is nearly as periodic (avoids half-time readings)
  const half = Math.round(bestLag / 2);
  if (half >= minLag && (60 * fps) / half <= 200 && ac[half] > 0.45 * ac[bestLag]) bestLag = half;
  const a = ac[bestLag - 1], b = ac[bestLag], c = ac[bestLag + 1];
  const den = a - 2 * b + c;
  const p = den !== 0 ? (0.5 * (a - c)) / den : 0;
  return (60 * fps) / (bestLag + Math.max(-0.5, Math.min(0.5, p)));
}

/** Dynamic-programming beat tracker (Ellis 2007). Returns beat times in seconds. */
function trackBeats(o: Float64Array, fps: number, offset: number, bpm: number) {
  const L = o.length;
  const period = (60 * fps) / bpm;
  let sd = 0;
  for (let i = 0; i < L; i++) sd += o[i] * o[i];
  sd = Math.sqrt(sd / L) || 1;
  const score = new Float64Array(L);
  const back = new Int32Array(L).fill(-1);
  const tight = 100;
  for (let t = 0; t < L; t++) {
    const lo = Math.max(0, Math.round(t - 2 * period)), hi = Math.round(t - period / 2);
    let best = 0, arg = -1;
    for (let u = lo; u <= hi; u++) {
      const r = Math.log((t - u) / period);
      const v = score[u] - tight * r * r;
      if (arg < 0 || v > best) { best = v; arg = u; }
    }
    score[t] = o[t] / sd + (arg >= 0 ? best : 0);
    back[t] = arg;
  }
  // start from the best-scoring frame in the final period
  let t = L - 1, bestV = -Infinity;
  for (let u = Math.max(0, Math.floor(L - period)); u < L; u++) if (score[u] > bestV) { bestV = score[u]; t = u; }
  const beats: number[] = [];
  while (t >= 0) { beats.push(t / fps + offset); t = back[t]; }
  return beats.reverse();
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
export type AnalyzeOpts = {
  /** Reuse beats/tempo from an earlier pass (e.g. when re-analysing stems without drums). */
  beats?: number[];
  bpm?: number;
};

export function analyze(x: Float32Array, sr: number, progress?: (p: number, label: string) => void, opts: AnalyzeOpts = {}): Analysis {
  const duration = x.length / sr;
  const HOP = 1024;
  // Long window: fine frequency resolution for tuning, key and bass
  const NL = 8192;
  progress?.(0.05, "Spectrum");
  const specL = stft(x, NL, HOP, Math.ceil((2200 * NL) / sr));
  progress?.(0.25, "Tuning");
  const cents = estimateTuning(specL, sr, NL);
  const aRef = 440 * Math.pow(2, cents / 1200);
  progress?.(0.3, "Key");
  const trebleL = chromagram(specL, sr, NL, aRef, 110, 2000);
  const bass = chromagram(specL, sr, NL, aRef, 40, 220);
  const bassRoot = chromagram(specL, sr, NL, aRef, 38, 130);
  const profile = new Float64Array(12);
  const sortedE = [...trebleL.energy].sort((a, b) => a - b);
  const gate = sortedE[Math.floor(sortedE.length * 0.2)] ?? 0;
  for (let t = 0; t < trebleL.chroma.length; t++) {
    if (trebleL.energy[t] < gate) continue;
    const c = trebleL.chroma[t], b = bass.chroma[t];
    let sc = 0, sb = 0;
    for (let i = 0; i < 12; i++) { sc += c[i]; sb += b[i]; }
    for (let i = 0; i < 12; i++) profile[i] += c[i] / (sc || 1) + (0.5 * b[i]) / (sb || 1);
  }
  let keyCandidates = detectKey(profile);

  progress?.(0.45, "Beats");
  let beats: number[], bpmRaw: number;
  if (opts.beats?.length && opts.bpm) {
    beats = opts.beats; bpmRaw = opts.bpm;
  } else {
    const { o, fps, offset } = onsetEnvelope(x, sr);
    bpmRaw = estimateTempo(o, fps);
    beats = trackBeats(o, fps, offset, bpmRaw);
  }
  // Chord grid: beats, split in half when beats are slow, padded to the song edges
  let grid: number[] = [];
  const period = 60 / bpmRaw;
  for (let i = 0; i < beats.length; i++) {
    grid.push(beats[i]);
    if (period > 0.55 && i + 1 < beats.length) grid.push((beats[i] + beats[i + 1]) / 2);
  }
  if (!grid.length) grid = Array.from({ length: Math.ceil(duration / 0.5) }, (_, i) => i * 0.5);
  while (grid[0] > period) grid.unshift(grid[0] - period);
  if (grid[0] > 0) grid.unshift(0);
  const lastGrid = grid[grid.length - 1];
  for (let t = lastGrid + period; t < duration; t += period) grid.push(t);
  grid.push(duration);

  progress?.(0.6, "Chords");
  // Short window for chords: sharper timing
  const NS = 4096;
  const specS = stft(x, NS, HOP, Math.ceil((2200 * NS) / sr));
  const trebleS = salienceChroma(specS, sr, NS, aRef, 43, 84);
  const tS = (i: number) => (i * HOP + NS / 2) / sr;
  const tL = (i: number) => (i * HOP + NL / 2) / sr;
  // Resample bass chroma (long window) onto the short-window frame times
  const bassS = trebleS.chroma.map((_, i) => bassRoot.chroma[Math.max(0, Math.min(bassRoot.chroma.length - 1, Math.round((tS(i) * sr - NL / 2) / HOP)))] ?? new Float64Array(12));
  const energyS = trebleS.energy.map((e) => Float64Array.of(e));
  void tL;

  const run = (k: KeyCandidate) => detectChords(trebleS.chroma, bassS, energyS, tS, grid, k);
  // Try the top keys: each re-runs the (cheap) beat-level chord pass, and the key that
  // best explains its own chords — combined with the pitch-profile score — wins.
  const top = keyCandidates.slice(0, 6);
  const best0 = top[0].score;
  const trials = top.map((k) => {
    const ch = run(k);
    return { k, ch, s: (k.score - best0) * 1.5 + keyFit(k, ch) };
  }).sort((a, b) => b.s - a.s);
  const chords = trials[0].ch;
  keyCandidates = [trials[0].k, ...keyCandidates.filter((c) => c !== trials[0].k)];
  const key = keyCandidates[0];
  progress?.(0.85, "Low end");
  const lowestNote = lowestBassNote(x, sr, aRef);
  progress?.(1, "Done");
  return {
    duration, key, keyCandidates: keyCandidates.slice(0, 5), bpm: Math.round(bpmRaw), cents, aRef, lowestNote, chords,
    beats: beats.map((b) => Math.round(b * 1000) / 1000),
  };
}

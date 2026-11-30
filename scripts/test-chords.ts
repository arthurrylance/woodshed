// Chord-tracking accuracy on synthetic "punk" material: distorted power chords,
// fast changes, bass, drums and a wandering vocal line. Reports frame accuracy.
import { analyze } from "../lib/dsp.ts";
import { chordLabel, keyName } from "../lib/music.ts";

const sr = 22050;
type Ch = [number, "maj" | "min"];

function rng(seed: number) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }

function song(opts: { prog: Ch[]; beatsPer: number[]; bpm: number; reps: number; cents: number; power: boolean; seed?: number }) {
  const beat = 60 / opts.bpm;
  const segs: { start: number; end: number; ch: Ch }[] = [];
  let t = 0.5;
  for (let r = 0; r < opts.reps; r++) opts.prog.forEach((ch, i) => { const d = opts.beatsPer[i % opts.beatsPer.length] * beat; segs.push({ start: t, end: t + d, ch }); t += d; });
  const x = new Float32Array(Math.ceil((t + 0.5) * sr));
  const rand = rng(opts.seed ?? 7);
  const hz = (m: number) => 440 * 2 ** ((m - 69 + opts.cents / 100) / 12);
  for (const s of segs) {
    const [root, q] = s.ch;
    const r0 = 40 + ((root - 4 + 12) % 12); // guitar root around E2..D#3 (+ half-step-down feel)
    const notes = opts.power ? [r0, r0 + 7, r0 + 12] : [r0, r0 + 7, r0 + 12, r0 + (q === "maj" ? 16 : 15)];
    const s0 = Math.floor(s.start * sr), n = Math.floor((s.end - s.start) * sr);
    // eighth-note palm-muted strumming, distorted
    for (let i = 0; i < n; i++) {
      const tt = i / sr;
      const eighth = (tt % (beat / 2)) / (beat / 2);
      const env = Math.exp(-eighth * 3) * 0.7 + 0.3;
      let v = 0;
      for (const m of notes) { const f = hz(m); v += Math.sin(2 * Math.PI * f * tt) + 0.5 * Math.sin(4 * Math.PI * f * tt + 1); }
      x[s0 + i] += 0.25 * Math.tanh(2.5 * v * env);
      // bass on root
      const fb = hz(r0 - 12);
      x[s0 + i] += 0.18 * Math.tanh(1.5 * (Math.sin(2 * Math.PI * fb * tt) + 0.3 * Math.sin(4 * Math.PI * fb * tt))) * env;
    }
    // vocal: chord tones + passing notes, 2 per beat
    const scale = [0, 2, 4, 5, 7, 9, 11].map((d) => d + 3); // Eb major
    for (let k = 0; k < (s.end - s.start) / (beat / 2); k++) {
      const pc = rand() < 0.6 ? [0, q === "maj" ? 4 : 3, 7][Math.floor(rand() * 3)] + root : scale[Math.floor(rand() * 7)];
      const f = hz(60 + ((pc % 12) + 12) % 12);
      const a = s0 + Math.floor(k * (beat / 2) * sr), len = Math.floor((beat / 2) * sr);
      for (let i = 0; i < len && a + i < x.length; i++) x[a + i] += 0.08 * Math.sin(2 * Math.PI * f * (i / sr) * (1 + 0.004 * Math.sin(i / sr * 30)));
    }
  }
  // drums: kick on 1 & 3, snare (noise) on 2 & 4, hats eighths
  for (let b = 0; b * beat < t; b++) {
    const s0 = Math.floor((0.5 + b * beat) * sr);
    for (let i = 0; i < 0.15 * sr && s0 + i < x.length; i++) {
      const tt = i / sr;
      if (b % 2 === 0) x[s0 + i] += 0.6 * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 18);
      else x[s0 + i] += 0.35 * (rand() * 2 - 1) * Math.exp(-tt * 25);
      if (i < 0.03 * sr) x[s0 + i] += 0.08 * (rand() * 2 - 1) * Math.exp(-tt * 120);
    }
  }
  return { x, segs };
}

function score(name: string, o: Parameters<typeof song>[0]) {
  const { x, segs } = song(o);
  const a = analyze(x, sr);
  let ok = 0, rootOk = 0, total = 0;
  for (let t = 0.6; t < segs[segs.length - 1].end; t += 0.05) {
    const gt = segs.find((s) => t >= s.start && t < s.end);
    if (!gt) continue;
    const est = a.chords.find((c) => t >= c.start && t < c.end);
    total++;
    if (est && est.root === gt.ch[0]) { rootOk++; if (est.quality === gt.ch[1]) ok++; }
  }
  const lab = (c: { root: number; quality: string }) => (c.quality === "N" ? "N" : chordLabel(c.root, c.quality as "maj", true));
  console.log(`${name.padEnd(34)} key ${keyName(a.key.tonic, a.key.mode).padEnd(9)} bpm ${String(a.bpm).padStart(3)}  root ${(100 * rootOk / total).toFixed(0)}%  full ${(100 * ok / total).toFixed(0)}%  segs ${a.chords.length}/${segs.length}`);
  if (process.env.SHOW) console.log("   ", a.chords.slice(0, 16).map((c) => `${lab(c)}@${c.start.toFixed(1)}`).join(" "));
  return ok / total;
}

const Eb = 3, Bb = 10, Cm = 0, Gm = 7, Ab = 8;
const verse: Ch[] = [[Eb, "maj"], [Bb, "maj"], [Cm, "min"], [Gm, "min"], [Ab, "maj"], [Eb, "maj"], [Bb, "maj"], [Bb, "maj"]];
const chorus: Ch[] = [[Ab, "maj"], [Bb, "maj"], [Eb, "maj"], [Eb, "maj"], [Ab, "maj"], [Bb, "maj"], [Eb, "maj"], [Bb, "maj"]];
let s = 0;
s += score("verse, power chords, 1 bar @175", { prog: verse, beatsPer: [4], bpm: 175, reps: 4, cents: -3, power: true });
s += score("verse, full chords, 1 bar @175", { prog: verse, beatsPer: [4], bpm: 175, reps: 4, cents: -3, power: false });
s += score("chorus, power, 2 beats @175", { prog: chorus, beatsPer: [2], bpm: 175, reps: 6, cents: 0, power: true });
s += score("verse, power, 2 beats @120", { prog: verse, beatsPer: [2], bpm: 120, reps: 4, cents: 10, power: true });
s += score("mixed 2/2/4 beats, full @140", { prog: verse, beatsPer: [2, 2, 4], bpm: 140, reps: 4, cents: 0, power: false });
console.log("mean full accuracy:", (100 * s / 5).toFixed(1) + "%");

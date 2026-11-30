// Synthesizes test songs and checks the analyzer's output.
import { analyze } from "../lib/dsp.ts";
import { keyName, chordLabel, suggestTuning, midiToName, pentatonicBoxes, STRING_NAMES } from "../lib/music.ts";

const sr = 22050;

function synth(opts: { prog: [number, "maj" | "min"][]; bassMidi: number[]; bpm: number; cents: number; bars: number }) {
  const beat = 60 / opts.bpm;
  const barLen = beat * 4;
  const total = barLen * opts.prog.length * opts.bars;
  const x = new Float32Array(Math.floor(total * sr));
  const hz = (m: number) => 440 * Math.pow(2, (m - 69 + opts.cents / 100) / 12);
  const add = (t0: number, dur: number, f: number, amp: number, harmonics = 6) => {
    const s0 = Math.floor(t0 * sr), n = Math.floor(dur * sr);
    for (let i = 0; i < n && s0 + i < x.length; i++) {
      const t = i / sr;
      const env = Math.min(1, t * 50) * Math.exp(-t * 1.2);
      let v = 0;
      for (let h = 1; h <= harmonics; h++) v += Math.sin(2 * Math.PI * f * h * t) / h;
      x[s0 + i] += amp * env * v;
    }
  };
  let t = 0;
  for (let bar = 0; bar < opts.bars; bar++) {
    opts.prog.forEach(([root, q], ci) => {
      const third = q === "maj" ? 4 : 3;
      for (const iv of [0, third, 7, 12]) add(t, barLen, hz(60 + root + iv), 0.08);
      for (let b = 0; b < 4; b++) {
        add(t + b * beat, beat * 0.9, hz(opts.bassMidi[ci]), 0.25, 3);
        // kick
        const s0 = Math.floor((t + b * beat) * sr);
        for (let i = 0; i < 0.08 * sr; i++) x[s0 + i] += 0.5 * Math.sin(2 * Math.PI * 60 * i / sr) * Math.exp(-i / sr * 40);
      }
      t += barLen;
    });
  }
  return x;
}

function run(name: string, opts: Parameters<typeof synth>[0]) {
  const t0 = Date.now();
  const a = analyze(synth(opts), sr);
  const tuning = suggestTuning(a.lowestNote);
  console.log(`\n== ${name} (${Date.now() - t0} ms)`);
  console.log("key:", keyName(a.key.tonic, a.key.mode), a.keyCandidates.slice(0,3).map(k=>k.score.toFixed(3)).join("/"), "alts:", a.keyCandidates.slice(1, 3).map((k) => keyName(k.tonic, k.mode)).join(", "));
  console.log("bpm:", a.bpm, "cents:", a.cents.toFixed(1), "A=", a.aRef.toFixed(1));
  console.log("lowest:", a.lowestNote != null ? midiToName(a.lowestNote) : null, "->", tuning.id);
  console.log("chords:", a.chords.slice(0, 10).map((c) => (c.quality === "N" ? "N" : chordLabel(c.root, c.quality))).join(" "));
}

// Am F C G, bass A1 F1 C2 G1, +20 cents, 100 bpm
run("A minor, +20c, 100bpm", { prog: [[9, "min"], [5, "maj"], [0, "maj"], [7, "maj"]], bassMidi: [33, 29, 36, 31], bpm: 100, cents: 20, bars: 6 });
// G D Em C, 128 bpm, bass with low E1
run("G major, 0c, 128bpm", { prog: [[7, "maj"], [2, "maj"], [4, "min"], [0, "maj"]], bassMidi: [31, 38, 28, 36], bpm: 128, cents: 0, bars: 6 });
// Eb tuned: Ebm-ish riff, low Eb1
run("Eb minor, low Eb1, 90bpm", { prog: [[3, "min"], [11, "maj"], [6, "maj"], [1, "maj"]], bassMidi: [27, 35, 30, 37], bpm: 90, cents: -8, bars: 6 });

const boxes = pentatonicBoxes(9);
console.log("\nA minor pentatonic box 1:", boxes[0].map((n) => `${STRING_NAMES[n.string]}${n.fret}`).join(" "));
console.log("box 2:", boxes[1].map((n) => `${STRING_NAMES[n.string]}${n.fret}`).join(" "));
console.log("box 5:", boxes[4].map((n) => `${STRING_NAMES[n.string]}${n.fret}`).join(" "));

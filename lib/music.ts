// Music theory helpers: note names, scales, pentatonic boxes, diatonic chords, chord shapes.

export type Mode = "major" | "minor";
export type Quality = "maj" | "min" | "dim";

const SHARPS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLATS = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

// Keys that conventionally use flats
const FLAT_MAJOR = new Set([5, 10, 3, 8, 1, 6]); // F Bb Eb Ab Db Gb
const FLAT_MINOR = new Set([2, 7, 0, 5, 10, 3]); // Dm Gm Cm Fm Bbm Ebm

export const mod12 = (n: number) => ((n % 12) + 12) % 12;

export function usesFlats(tonic: number, mode: Mode) {
  return mode === "major" ? FLAT_MAJOR.has(mod12(tonic)) : FLAT_MINOR.has(mod12(tonic));
}

export function noteName(pc: number, flats = false) {
  return (flats ? FLATS : SHARPS)[mod12(pc)];
}

export function keyName(tonic: number, mode: Mode) {
  return `${noteName(tonic, usesFlats(tonic, mode))} ${mode}`;
}

export function midiToName(midi: number, flats = false) {
  return `${noteName(midi, flats)}${Math.floor(midi / 12) - 1}`;
}

export function chordLabel(root: number, q: Quality, flats = false) {
  return noteName(root, flats) + (q === "min" ? "m" : q === "dim" ? "°" : "");
}

// Standard tuning open-string MIDI notes, low E -> high e
export const STANDARD = [40, 45, 50, 55, 59, 64];
export const STRING_NAMES = ["E", "A", "D", "G", "B", "e"];

/** Relative minor tonic for a key (minor keys return themselves). */
export function pentatonicMinorRoot(tonic: number, mode: Mode) {
  return mode === "major" ? mod12(tonic + 9) : mod12(tonic);
}

const MINOR_PENT = [0, 3, 5, 7, 10];

export type FretNote = { string: number; fret: number; pc: number; degree: number };

/**
 * The five minor-pentatonic boxes. Each box is 12 consecutive scale notes,
 * two per string, starting from scale degree `box` on the low E string.
 */
export function pentatonicBoxes(minorRoot: number): FretNote[][] {
  const scalePcs = MINOR_PENT.map((i) => mod12(minorRoot + i));
  // Box 1 starts on the root on the low E string, kept between fret 1 and 12.
  let rootFret = mod12(minorRoot - 4);
  if (rootFret === 0) rootFret = 12;
  const startMidi = STANDARD[0] + rootFret;

  // Ascending list of scale pitches from startMidi
  const pitches: number[] = [];
  for (let m = startMidi; pitches.length < 40; m++) {
    if (scalePcs.includes(mod12(m))) pitches.push(m);
  }

  const boxes: FretNote[][] = [];
  for (let b = 0; b < 5; b++) {
    const notes: FretNote[] = [];
    for (let i = 0; i < 12; i++) {
      const midi = pitches[b + i];
      const s = Math.floor(i / 2);
      let fret = midi - STANDARD[s];
      notes.push({ string: s, fret, pc: mod12(midi), degree: MINOR_PENT.indexOf(mod12(midi - minorRoot)) });
    }
    // Wrap boxes that drift too high down an octave
    const minFret = Math.min(...notes.map((n) => n.fret));
    if (minFret >= 12) notes.forEach((n) => (n.fret -= 12));
    boxes.push(notes);
  }
  return boxes;
}

/** All notes of a pitch-class set across the neck (frets 0..maxFret). */
export function scaleOnNeck(pcs: number[], maxFret = 15): FretNote[] {
  const out: FretNote[] = [];
  for (let s = 0; s < 6; s++) {
    for (let f = 0; f <= maxFret; f++) {
      const pc = mod12(STANDARD[s] + f);
      const d = pcs.indexOf(pc);
      if (d >= 0) out.push({ string: s, fret: f, pc, degree: d });
    }
  }
  return out;
}

export function minorPentatonicPcs(minorRoot: number) {
  return MINOR_PENT.map((i) => mod12(minorRoot + i));
}

export type DiatonicChord = { root: number; quality: Quality; roman: string };

export function diatonicChords(tonic: number, mode: Mode): DiatonicChord[] {
  if (mode === "major") {
    const steps = [0, 2, 4, 5, 7, 9, 11];
    const qs: Quality[] = ["maj", "min", "min", "maj", "maj", "min", "dim"];
    const rn = ["I", "ii", "iii", "IV", "V", "vi", "vii°"];
    return steps.map((s, i) => ({ root: mod12(tonic + s), quality: qs[i], roman: rn[i] }));
  }
  const steps = [0, 2, 3, 5, 7, 8, 10];
  const qs: Quality[] = ["min", "dim", "maj", "min", "min", "maj", "maj"];
  const rn = ["i", "ii°", "III", "iv", "v", "VI", "VII"];
  const list = steps.map((s, i) => ({ root: mod12(tonic + s), quality: qs[i], roman: rn[i] }));
  // Harmonic-minor V is very common in practice
  list.push({ root: mod12(tonic + 7), quality: "maj", roman: "V" });
  return list;
}

/** Common progressions to jam over, expressed as scale degrees of the key. */
export function suggestedProgressions(tonic: number, mode: Mode) {
  const d = diatonicChords(tonic, mode);
  const pick = (...idx: number[]) => idx.map((i) => d[i]);
  return mode === "major"
    ? [
        { name: "I–V–vi–IV", chords: pick(0, 4, 5, 3) },
        { name: "I–IV–V", chords: pick(0, 3, 4) },
        { name: "ii–V–I", chords: pick(1, 4, 0) },
      ]
    : [
        { name: "i–VI–III–VII", chords: pick(0, 5, 2, 6) },
        { name: "i–iv–v", chords: pick(0, 3, 4) },
        { name: "i–VII–VI–V", chords: pick(0, 6, 5, 7) },
      ];
}

// Chord voicings: 6 frets low E -> high e, -1 = muted
const OPEN: Record<string, number[]> = {
  "0maj": [-1, 3, 2, 0, 1, 0], // C
  "9maj": [-1, 0, 2, 2, 2, 0], // A
  "7maj": [3, 2, 0, 0, 0, 3], // G
  "4maj": [0, 2, 2, 1, 0, 0], // E
  "2maj": [-1, -1, 0, 2, 3, 2], // D
  "9min": [-1, 0, 2, 2, 1, 0], // Am
  "4min": [0, 2, 2, 0, 0, 0], // Em
  "2min": [-1, -1, 0, 2, 3, 1], // Dm
};

export function chordShape(root: number, q: Quality): number[] {
  const open = OPEN[`${mod12(root)}${q}`];
  if (open) return open;
  if (q === "dim") {
    const b = mod12(root - 9);
    return [-1, b, b + 1, b + 2, b + 1, -1];
  }
  let e = mod12(root - 4);
  if (e === 0) e = 12;
  let a = mod12(root - 9);
  if (a === 0) a = 12;
  const eShape = q === "maj" ? [e, e + 2, e + 2, e + 1, e, e] : [e, e + 2, e + 2, e, e, e];
  const aShape = q === "maj" ? [-1, a, a + 2, a + 2, a + 2, a] : [-1, a, a + 2, a + 2, a + 1, a];
  return e <= a ? eShape : aShape;
}

// Guitar tunings (low -> high, MIDI)
export const TUNINGS: { id: string; name: string; notes: number[] }[] = [
  { id: "standard", name: "Standard", notes: [40, 45, 50, 55, 59, 64] },
  { id: "dropd", name: "Drop D", notes: [38, 45, 50, 55, 59, 64] },
  { id: "eb", name: "Half step down (E♭)", notes: [39, 44, 49, 54, 58, 63] },
  { id: "dstd", name: "Whole step down (D)", notes: [38, 43, 48, 53, 57, 62] },
  { id: "dropcs", name: "Drop C#", notes: [37, 44, 49, 54, 58, 63] },
  { id: "dropc", name: "Drop C", notes: [36, 43, 48, 53, 57, 62] },
];

/** Suggest a guitar tuning from the lowest commonly-played bass note. */
export function suggestTuning(lowestMidi: number | null): { id: string; reason: string } {
  if (lowestMidi == null) return { id: "standard", reason: "No clear low end — standard should work." };
  // A standard-tuned bass bottoms out at E1 (MIDI 28); anything lower implies down-tuning.
  const l = lowestMidi;
  const n = midiToName(lowestMidi, true);
  if (l >= 28) return { id: "standard", reason: `Lowest note is ${n} — fits standard tuning.` };
  if (l === 27) return { id: "eb", reason: `Lowest note is ${n} — likely tuned a half step down.` };
  if (l === 26) return { id: "dropd", reason: `Lowest note is ${n} — try Drop D (or D standard).` };
  if (l === 25) return { id: "dropcs", reason: `Lowest note is ${n} — try Drop C#.` };
  return { id: "dropc", reason: `Lowest note is ${n} — try Drop C.` };
}

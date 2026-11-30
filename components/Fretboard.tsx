"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  keyName, minorPentatonicPcs, mod12, noteName, pentatonicBoxes, pentatonicMinorRoot, scaleOnNeck,
  STRING_NAMES, STANDARD, usesFlats, type Mode,
} from "@/lib/music";

const FRETS = 15;
const W = 920, H = 190, X0 = 70, Y0 = 22, SH = 28;
const fx = (f: number) => X0 + (f - 0.5) * ((W - X0 - 10) / FRETS);
const sy = (s: number) => Y0 + (5 - s) * SH; // high e on top

export default function Fretboard({ tonic, mode }: { tonic: number; mode: Mode }) {
  const [box, setBox] = useState<number | "all">(0);
  const [blues, setBlues] = useState(false);
  const minorRoot = pentatonicMinorRoot(tonic, mode);
  const flats = usesFlats(tonic, mode);
  const boxes = useMemo(() => pentatonicBoxes(minorRoot), [minorRoot]);
  const all = useMemo(() => scaleOnNeck(minorPentatonicPcs(minorRoot), FRETS), [minorRoot]);
  const bluePc = mod12(minorRoot + 6);
  const blueNotes = useMemo(() => (blues ? scaleOnNeck([bluePc], FRETS) : []), [blues, bluePc]);

  const active = box === "all" ? all : boxes[box];
  const scroller = useRef<HTMLDivElement>(null);
  // On narrow screens, scroll the selected box into view
  useEffect(() => {
    const el = scroller.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    const lo = box === "all" ? 0 : Math.min(...active.map((n) => n.fret));
    el.scrollTo({ left: Math.max(0, (fx(lo - 1) / W) * el.scrollWidth), behavior: "smooth" });
  }, [box, active]);
  const activeSet = new Set(active.map((n) => `${n.string}:${n.fret}`));
  const box1Fret = boxes[0][0].fret;
  const rootName = noteName(minorRoot, flats);
  const tonicName = noteName(tonic, flats);
  const isRoot = (pc: number) => pc === mod12(tonic);

  // Blue notes that fall inside the selected box's fret range
  const range = (s: number) => {
    const fs = active.filter((n) => n.string === s).map((n) => n.fret);
    return [Math.min(...fs), Math.max(...fs)];
  };

  return (
    <div>
      <p className="lede">
        Start at <b>fret {box1Fret}</b> — the {rootName} on the low E string is box 1.
        {mode === "major" ? (
          <> The song is in {keyName(tonic, mode)}, so play <b>{rootName} minor pentatonic</b> shapes — same notes as {tonicName} major pentatonic. Land on <span className="accent">{tonicName}</span> to sound resolved.</>
        ) : (
          <> Use <b>{rootName} minor pentatonic</b>; resolve to <span className="accent">{tonicName}</span>.</>
        )}
        {box1Fret <= 3 && <> Same shape also sits at fret {box1Fret + 12}.</>}
      </p>
      <div className="row gap wrap" style={{ marginBottom: 14 }}>
        <div className="seg">
          {[0, 1, 2, 3, 4].map((b) => (
            <button key={b} className={box === b ? "on" : ""} onClick={() => setBox(b)}>Box {b + 1}</button>
          ))}
          <button className={box === "all" ? "on" : ""} onClick={() => setBox("all")}>All</button>
        </div>
        <label className="check">
          <input type="checkbox" checked={blues} onChange={(e) => setBlues(e.target.checked)} /> Blue note ({noteName(bluePc, true)})
        </label>
      </div>
      <div className="scroll-x" ref={scroller}>
        <svg viewBox={`0 0 ${W} ${H}`} className="fretboard" role="img" aria-label="Pentatonic positions">
          {/* fret wires */}
          {Array.from({ length: FRETS + 1 }, (_, f) => (
            <line key={f} x1={fx(f + 0.5)} x2={fx(f + 0.5)} y1={sy(5)} y2={sy(0)} className={f === 0 ? "nut" : "fret"} />
          ))}
          {/* strings */}
          {STANDARD.map((_, s) => (
            <g key={s}>
              <line x1={fx(0.5)} x2={fx(FRETS + 0.5)} y1={sy(s)} y2={sy(s)} className="string" strokeWidth={0.6 + (5 - s) * 0.25} />
              <text x={10} y={sy(s) + 4} className="strlabel">{STRING_NAMES[s]}</text>
            </g>
          ))}
          {/* inlays */}
          {[3, 5, 7, 9, 15].map((f) => <circle key={f} cx={fx(f)} cy={H - 8} r={2.5} className="inlay" />)}
          <circle cx={fx(12) - 5} cy={H - 8} r={2.5} className="inlay" />
          <circle cx={fx(12) + 5} cy={H - 8} r={2.5} className="inlay" />
          {[1, 3, 5, 7, 9, 12, 15].map((f) => <text key={f} x={fx(f)} y={12} className="fretnum">{f}</text>)}
          {/* ghost notes */}
          {box !== "all" && all.filter((n) => !activeSet.has(`${n.string}:${n.fret}`)).map((n) => (
            <circle key={`g${n.string}-${n.fret}`} cx={fx(n.fret)} cy={sy(n.string)} r={4} className="ghost" />
          ))}
          {/* blue notes */}
          {blueNotes.filter((n) => {
            if (box === "all") return true;
            const [lo, hi] = range(n.string);
            return n.fret >= lo && n.fret <= hi;
          }).map((n) => (
            <g key={`b${n.string}-${n.fret}`}>
              <circle cx={fx(n.fret)} cy={sy(n.string)} r={10} className="blue" />
              <text x={fx(n.fret)} y={sy(n.string) + 3.5} className="dotlabel">{noteName(n.pc, true)}</text>
            </g>
          ))}
          {/* active notes */}
          {active.map((n) => (
            <g key={`a${n.string}-${n.fret}`}>
              <circle cx={fx(n.fret)} cy={sy(n.string)} r={10.5} className={isRoot(n.pc) ? "dot root" : "dot"} />
              <text x={fx(n.fret)} y={sy(n.string) + 3.5} className={isRoot(n.pc) ? "dotlabel dark" : "dotlabel"}>{noteName(n.pc, flats)}</text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

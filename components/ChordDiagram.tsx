import { chordLabel, chordShape, type Quality } from "@/lib/music";

export default function ChordDiagram({ root, quality, flats, sub, active }: {
  root: number; quality: Quality; flats: boolean; sub?: string; active?: boolean;
}) {
  const shape = chordShape(root, quality);
  const played = shape.filter((f) => f > 0);
  const maxF = Math.max(0, ...played);
  const minF = played.length ? Math.min(...played) : 1;
  const base = maxF <= 4 ? 1 : minF; // first fret shown
  const W = 64, H = 78, x0 = 8, y0 = 16, dx = 9.6, dy = 12;
  const barre = shape[0] > 0 && shape[0] === minF && shape[5] === minF && base > 1;
  return (
    <figure className={`chord ${active ? "active" : ""}`}>
      <figcaption>{chordLabel(root, quality, flats)}</figcaption>
      <svg viewBox={`0 0 ${W + 12} ${H}`} width={W + 12} height={H} aria-hidden>
        {base === 1 ? <line x1={x0} x2={x0 + dx * 5} y1={y0} y2={y0} className="nut" /> : <text x={x0 + dx * 5 + 4} y={y0 + dy * 0.75} className="basefret">{base}</text>}
        {Array.from({ length: 5 }, (_, i) => <line key={i} x1={x0} x2={x0 + dx * 5} y1={y0 + dy * i} y2={y0 + dy * i} className="fret" />)}
        {Array.from({ length: 6 }, (_, s) => <line key={s} x1={x0 + dx * s} x2={x0 + dx * s} y1={y0} y2={y0 + dy * 4} className="string" />)}
        {barre && <rect x={x0 - 3} y={y0 + dy * (minF - base) + 2} width={dx * 5 + 6} height={dy - 4} rx={4} className="dotfill" />}
        {shape.map((f, s) => {
          const x = x0 + dx * s;
          if (f < 0) return <text key={s} x={x} y={y0 - 5} className="mark">×</text>;
          if (f === 0) return <circle key={s} cx={x} cy={y0 - 8} r={2.6} className="open" />;
          return <circle key={s} cx={x} cy={y0 + dy * (f - base) + dy / 2} r={3.8} className="dotfill" />;
        })}
      </svg>
      {sub && <span className="sub">{sub}</span>}
    </figure>
  );
}

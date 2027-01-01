/**
 * Season progression on the League tab (F-191): cumulative points per round for every team, drawn
 * as inline SVG (no chart library: the page is lazy and the budget is tight). Focus and context:
 * the viewer's line is gold and labelled, the leader's is the text colour and labelled, everyone
 * else is a thin muted line. A round with no stored result breaks every line (a gap, never a zero).
 * Each round column carries a tooltip with the standings after it, and the numbers are offered as
 * a table. Loaded on its own chunk.
 */
import { AsTable } from './bits';
import { useNarrow } from '../lib/useNarrow';
import { coverageLine, type Progression } from '../data/leagueTab';

/**
 * Two drawing sizes. The SVG scales to its tile, so a 640-wide drawing on a 390px phone shrank its
 * 10px labels to about 5px. A phone gets a drawing sized for its width instead, with larger text,
 * so the axis labels and the line labels read at about 11px or more on screen.
 */
const WIDE = { W: 640, H: 220, L: 40, R: 96, T: 12, B: 24, fs: 10, maxLabels: 12, name: 12 };
const NARROW = { W: 360, H: 250, L: 36, R: 74, T: 14, B: 28, fs: 12.5, maxLabels: 6, name: 7 };

export default function ProgressionChart({ data }: { data: Progression }) {
  const narrow = useNarrow();
  const { W, H, L, R, T, B, fs, maxLabels, name } = narrow ? NARROW : WIDE;
  const { rounds, series } = data;
  const every = Math.max(1, Math.ceil(rounds.length / maxLabels));
  const max = Math.max(1, ...series.flatMap((s) => s.values.filter((v): v is number => v != null)));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const x = (i: number) => L + (rounds.length === 1 ? (W - L - R) / 2 : (i / (rounds.length - 1)) * (W - L - R));
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const path = (vals: Array<number | null>) => vals.map((v, i) => (v == null ? '' : `${i > 0 && vals[i - 1] != null ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join('');
  const me = series.find((s) => s.me) ?? null;
  const lead = series[0] ?? null;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, k) => k * step);
  const lastOf = (s: Progression['series'][number]) => { for (let i = s.values.length - 1; i >= 0; i--) if (s.values[i] != null) return { i, v: s.values[i] as number }; return null; };
  // direct labels at the line ends, nudged apart when the two would collide
  const labels = [lead, me && me !== lead ? me : null].filter((s): s is NonNullable<typeof s> => !!s).map((s) => ({ s, end: lastOf(s) })).filter((l) => l.end);
  if (labels.length === 2 && Math.abs(y(labels[0].end!.v) - y(labels[1].end!.v)) < fs * 1.4) {
    const [a, b] = labels[0].end!.v >= labels[1].end!.v ? [0, 1] : [1, 0];
    (labels[a] as { dy?: number }).dy = -7; (labels[b] as { dy?: number }).dy = 7;
  }
  const ordered = [...series.filter((s) => s !== me && s !== lead), ...(lead && lead !== me ? [lead] : []), ...(me ? [me] : [])];
  const tipFor = (i: number) => {
    const at = series.filter((s) => s.values[i] != null).sort((a, b) => (b.values[i] as number) - (a.values[i] as number));
    if (!at.length) return `Round ${rounds[i]}: no stored result`;
    return `After round ${rounds[i]}\n${at.slice(0, 5).map((s, k) => `${k + 1}. ${s.team}${s.me ? ' (you)' : ''} · ${(s.values[i] as number).toLocaleString()}`).join('\n')}${me && !at.slice(0, 5).includes(me) && me.values[i] != null ? `\n${at.indexOf(me) + 1}. ${me.team} (you) · ${(me.values[i] as number).toLocaleString()}` : ''}`;
  };
  const colW = rounds.length > 1 ? (W - L - R) / (rounds.length - 1) : W - L - R;

  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Cumulative points per round, ${coverageLine(data).toLowerCase()}. ${me ? `You: ${(lastOf(me)?.v ?? 0).toLocaleString()}. ` : ''}${lead ? `Leader ${lead.team}: ${(lastOf(lead)?.v ?? 0).toLocaleString()}.` : ''}`} style={{ display: 'block', maxHeight: narrow ? 340 : 260 }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--borderL)" strokeWidth="1" />
            <text x={L - 6} y={y(t) + fs * 0.35} textAnchor="end" style={{ fontSize: fs }}>{t >= 1000 ? `${t / 1000}k` : t}</text>
          </g>
        ))}
        {rounds.map((n, i) => (
          (i % every === 0 || i === rounds.length - 1) && !(i !== rounds.length - 1 && rounds.length - 1 - i < every) ? <text key={n} x={x(i)} y={H - 6} textAnchor="middle" style={{ fontSize: fs, ...(data.missing.includes(n) ? { fill: 'var(--borderS)' } : {}) }}>R{n}</text> : null
        ))}
        {data.missing.map((n) => { const i = rounds.indexOf(n); return <line key={`gap${n}`} x1={x(i)} x2={x(i)} y1={T} y2={H - B} stroke="var(--borderS)" strokeDasharray="2 3" />; })}
        {ordered.map((s) => (
          <path key={s.userId} d={path(s.values)} fill="none" stroke={s === me ? 'var(--gold)' : s === lead ? 'var(--fg2)' : 'var(--borderS)'} strokeWidth={s === me ? 2.5 : s === lead ? 2 : 1.25} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {me ? me.values.map((v, i) => (v == null ? null : <circle key={i} cx={x(i)} cy={y(v)} r="3.5" fill="var(--gold)" stroke="var(--card)" strokeWidth="2" />)) : null}
        {labels.map(({ s, end, ...rest }) => (
          <text key={s.userId} x={x(end!.i) + 6} y={y(end!.v) + fs * 0.35 + ((rest as { dy?: number }).dy ?? 0) * (fs / 10)} style={{ fill: s === me ? 'var(--fg)' : 'var(--fg2)', fontWeight: 700, fontSize: fs }}>
            {s === me ? 'You' : trim(s.team, name)} {end!.v.toLocaleString()}
          </text>
        ))}
        {/* hover columns: wider than the marks, one per round */}
        {rounds.map((n, i) => (
          <rect key={`hit${n}`} x={x(i) - colW / 2} y={T} width={colW} height={H - T - B} fill="transparent" data-tip={tipFor(i)} tabIndex={0} role="img" aria-label={tipFor(i).replace(/\n/g, '. ')} />
        ))}
      </svg>
      <div className="srow mut" style={{ fontSize: 11 }}>
        <span><span aria-hidden="true" style={{ display: 'inline-block', width: 14, height: 3, background: 'var(--gold)', verticalAlign: 'middle', borderRadius: 2 }} /> You{me ? ` · ${me.team}` : ' (not in these rounds)'}</span>
        {lead && lead !== me ? <span><span aria-hidden="true" style={{ display: 'inline-block', width: 14, height: 2, background: 'var(--fg2)', verticalAlign: 'middle', borderRadius: 2 }} /> Leader · {lead.team}</span> : null}
        <span><span aria-hidden="true" style={{ display: 'inline-block', width: 14, height: 1.5, background: 'var(--borderS)', verticalAlign: 'middle' }} /> Rest of the league</span>
      </div>
      <AsTable caption="Cumulative points per round" head={['Team', ...rounds.map((n) => `R${n}`)]} rows={series.map((s) => [`${s.team}${s.me ? ' (you)' : ''}`, ...s.values.map((v) => (v == null ? '—' : v.toLocaleString()))])} />
    </>
  );
}

const trim = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
function niceStep(max: number): number {
  const raw = max / 4, mag = 10 ** Math.floor(Math.log10(raw)), n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { useEvents, useNow, useTrails, type Asset, type Fix } from "./core";
import { clock, minute, span, speed, zoneOffset } from "./format";
import { fixAt } from "./map";
import { taskName } from "./state";
import { useUi } from "./ui";
import { jobsOf, silences, timeOf } from "./work";

const ranges = { "10 min": 600_000, "1 h": 3600_000, Run: Infinity };
const steps = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].map(s => s * 1000);
const graph = { top: 46, height: 30 };

function graphOf(trail: Fix[], x: (time: number) => number, from: number, width: number) {
  const top = Math.max(...trail.map(f => f.speed)) * 1.1;
  if (top < 0.5) return;
  const columns = new Map<number, number>();
  for (const f of trail) {
    if (f.time < from) continue;
    const column = Math.round(x(f.time) / 2) * 2;
    columns.set(column, Math.max(columns.get(column) ?? 0, f.speed));
  }
  const base = graph.top + graph.height;
  const shown = [...columns].filter(([c]) => c <= width);
  const points = shown.map(([c, value]) => `${c},${(base - (value / top) * graph.height).toFixed(1)}`);
  if (points.length < 2) return;
  const [first] = shown[0], [last] = shown.at(-1)!;
  return { top: top / 1.1, line: "M" + points.join("L"), area: `M${first},${base}L${points.join("L")}L${last},${base}Z` };
}

export function Timeline({ asset }: { asset: Asset }) {
  const trail = useTrails(t => t[asset.id]);
  const events = useEvents();
  const now = useNow();
  const at = useUi(u => u.at);
  const following = useUi(u => u.follow === asset.id);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [range, setRange] = useState<keyof typeof ranges>("Run");
  const [hover, setHover] = useState<number>();
  useEffect(() => {
    const watch = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);

  const start = trail?.[0]?.time ?? (events[0] ? timeOf(events[0]) : now);
  const from = Math.max(start, now - ranges[range]);
  const scale = width / Math.max(1000, now - from);
  const x = (time: number) => (time - from) * scale;
  const time = (event: PointerEvent) => {
    const left = box.current!.getBoundingClientRect().left;
    return Math.round(Math.min(now, Math.max(from, from + (event.clientX - left) / scale)));
  };
  const jobs = useMemo(() => jobsOf(events, asset.id).filter(j => j.startedAt), [events, asset.id]);
  const gaps = useMemo(() => silences(events, asset.id), [events, asset.id]);
  const shape = trail && graphOf(trail, x, from, width);
  const step = steps.find(s => s * scale > 74) ?? steps.at(-1)!;
  const zone = -zoneOffset(now);
  const ticks: number[] = [];
  for (let t = Math.ceil((from - zone) / step) * step + zone; x(t) < width - 34; t += step) ticks.push(t);
  const reading = hover ?? at;
  const fix = reading !== undefined && trail?.length ? fixAt(trail, reading) : undefined;

  return (
    <section className="timeline" aria-label="Timeline">
      <header>
        {at === undefined
          ? <b>{asset.name} since {clock(start)}</b>
          : <><b>{clock(at)}</b><span>{span(now - at)} ago</span><button className="text-button" onClick={() => useUi.setState({ at: undefined })}>Back to live</button></>}
        {following && <button className="text-button" onClick={() => useUi.setState({ follow: undefined })}>Stop following</button>}
        <div className="ranges" role="group" aria-label="Time range">
          {(Object.keys(ranges) as (keyof typeof ranges)[]).map(r => <button key={r} aria-pressed={r === range} onClick={() => setRange(r)}>{r}</button>)}
        </div>
      </header>
      <div className="track" ref={box}
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); useUi.setState({ at: time(e) }); }}
        onPointerMove={e => { setHover(time(e)); if (e.buttons) useUi.setState({ at: time(e) }); }}
        onPointerLeave={() => setHover(undefined)}>
        <svg width={width} height={graph.top + graph.height}>
          {ticks.map(t => <g key={t}><line className="tick" x1={x(t)} x2={x(t)} y1={14} y2={graph.top + graph.height} /><text x={x(t) + 4} y={11}>{step < 60_000 ? clock(t) : minute(t)}</text></g>)}
          {gaps.map(({ from: a, to }) => <rect className="gap" key={a} x={Math.max(0, x(a))} width={Math.max(2, x(to ?? now) - Math.max(0, x(a)))} y={16} height={graph.top + graph.height - 16} />)}
          {shape && <><path className="area" d={shape.area} /><path className="speed" d={shape.line} /><text x={4} y={graph.top + graph.height - 5}>{speed(shape.top)} top</text></>}
          {jobs.map(job => {
            const left = Math.max(0, x(job.startedAt!)), end = x(job.endedAt ?? now);
            return end > 0 && (
              <g key={job.id} className="job" data-end={job.end}>
                <rect x={left} width={Math.max(3, end - left)} y={19} height={17} />
                {end - left > 46 && <text x={left + 6} y={31}>{taskName(job.action)} {job.id}</text>}
              </g>
            );
          })}
          {at !== undefined && <line className="pin" x1={x(at)} x2={x(at)} y1={0} y2={graph.top + graph.height} />}
          {hover !== undefined && <line className="hover" x1={x(hover)} x2={x(hover)} y1={14} y2={graph.top + graph.height} />}
        </svg>
        {hover !== undefined && fix && (
          <output style={{ transform: `translateX(${Math.min(width - 128, x(hover) + 6)}px)` }}>{clock(hover)}  {speed(fix.speed)}</output>
        )}
      </div>
    </section>
  );
}

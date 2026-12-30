import { useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useEvents, useNow, useTrails, type Asset, type Fix } from "./core";
import { clock, minute, span, speed, ticksOf } from "./format";
import { fixAt } from "./map";
import { shared } from "./moves";
import { taskName } from "./state";
import { useUi } from "./ui";
import { silences, timeOf, useJobs } from "./work";

const ranges = { "10 min": 600_000, "1 h": 3600_000, Run: Infinity };
const graph = { top: 46, height: 30 };

function graphOf(trail: Fix[], x: (time: number) => number, from: number, width: number) {
  let peak = 0;
  const columns = new Map<number, number>();
  for (const { time, speed } of trail) {
    if (speed === undefined) continue;
    peak = Math.max(peak, speed);
    if (time < from) continue;
    const column = Math.round(x(time) / 2) * 2;
    if (column <= width) columns.set(column, Math.max(columns.get(column) ?? 0, speed));
  }
  const top = peak * 1.1;
  if (top < 0.5 || !columns.size) return;
  const base = graph.top + graph.height;
  const shown = [...columns];
  const y = (value: number) => base - (value / top) * graph.height;
  const points = shown.map(([c, value]) => `${c},${y(value).toFixed(1)}`);
  const [first] = shown[0], [last] = shown.at(-1)!;
  const dot = shown.length === 1 ? { cx: first, cy: y(shown[0][1]) } : undefined;
  return { top: peak, dot, line: "M" + points.join("L"), area: `M${first},${base}L${points.join("L")}L${last},${base}Z` };
}

/** The stretch of time a chart covers, and the instant the pointer reads. The map's Timeline and the Asset screen share it. */
export function useSpan(asset: Asset) {
  const trail = useTrails(t => t[asset.id]);
  const events = useEvents();
  const now = useNow();
  const at = useUi(u => u.at);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [range, setRange] = useState<keyof typeof ranges>("Run");
  const [hover, setHover] = useState<number>();
  useLayoutEffect(() => {
    setWidth(box.current!.clientWidth);
    const watch = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  const start = trail?.[0]?.time ?? (events[0] ? timeOf(events[0]) : now);
  const from = Math.max(start, now - ranges[range]);
  const scale = width / Math.max(1000, now - from);
  const x = useCallback((time: number) => (time - from) * scale, [from, scale]);
  const time = (event: PointerEvent) => {
    const left = box.current!.getBoundingClientRect().left;
    return Math.round(Math.min(now, Math.max(from, from + (event.clientX - left) / scale)));
  };
  const jobs = useJobs(asset.id);
  const gaps = useMemo(() => silences(events, asset.id), [events, asset.id]);
  return {
    trail, now, at, box, width, range, setRange, hover, start, from, jobs, gaps,
    x, ticks: ticksOf(from, now - 34 / scale, 74 / scale),
    pointer: {
      onPointerDown(e: PointerEvent) { e.currentTarget.setPointerCapture(e.pointerId); useUi.setState({ at: time(e) }); },
      onPointerMove(e: PointerEvent) { setHover(time(e)); if (e.buttons) useUi.setState({ at: time(e) }); },
      onPointerLeave() { setHover(undefined); },
    },
  };
}
export type Span = ReturnType<typeof useSpan>;

export function SpanHead({ asset, span: { at, now, start, range, setRange }, children }: { asset: Asset; span: Span; children?: ReactNode }) {
  return (
    <header>
      {at === undefined
        ? <b {...shared("asset", asset.id, "since")}>{asset.name} since {clock(start)}</b>
        : <><b>{clock(at)}</b><span>{span(now - at)} ago</span><button className="text-button" onClick={() => useUi.setState({ at: undefined })}>Back to live</button></>}
      {children}
      <div className="ranges" {...shared("asset", asset.id, "ranges")} role="group" aria-label="Time range">
        {(Object.keys(ranges) as (keyof typeof ranges)[]).map(r => <button key={r} aria-pressed={r === range} onClick={() => setRange(r)}>{r}</button>)}
      </div>
    </header>
  );
}

export function Jobs({ span: { jobs, x, now }, top }: { span: Span; top: number }) {
  return jobs.map(job => {
    if (job.startedAt === undefined) return null;
    const left = Math.max(0, x(job.startedAt)), end = x(job.endedAt ?? now);
    return end > 0 && (
      <g key={job.id} className="job" data-end={job.end}>
        <rect x={left} width={Math.max(3, end - left)} y={top} height={17} />
        {end - left > 46 && <text x={left + 6} y={top + 12}>{taskName(job.action)} {job.id}</text>}
      </g>
    );
  });
}

export function Timeline({ asset }: { asset: Asset }) {
  const over = useSpan(asset);
  const { trail, now, at, box, width, hover, from, gaps, x, ticks: { step, ticks }, pointer } = over;
  const following = useUi(u => u.follow === asset.id);
  const shape = useMemo(() => trail && graphOf(trail, x, from, width), [trail, x, from, width]);
  const reading = hover ?? at;
  const fix = reading !== undefined && trail?.length ? fixAt(trail, reading) : undefined;

  return (
    <section className="timeline" aria-label="Timeline">
      <SpanHead asset={asset} span={over}>
        {following && <button className="text-button" onClick={() => useUi.setState({ follow: undefined })}>Stop following</button>}
      </SpanHead>
      <div className="track" ref={box} {...pointer}>
        <svg width={width} height={graph.top + graph.height}>
          {ticks.map(t => <g key={t}><line className="tick" x1={x(t)} x2={x(t)} y1={14} y2={graph.top + graph.height} /><text x={x(t) + 4} y={11}>{step < 60_000 ? clock(t) : minute(t)}</text></g>)}
          {gaps.map(({ from: a, to }) => <rect className="gap" key={a} x={Math.max(0, x(a))} width={Math.max(2, x(to ?? now) - Math.max(0, x(a)))} y={16} height={graph.top + graph.height - 16} />)}
          {shape && <>
            <g {...shared("asset", asset.id, "chart")}>
              {shape.dot ? <circle className="speed" {...shape.dot} r={2} /> : <><path className="area" d={shape.area} /><path className="speed" d={shape.line} /></>}
            </g>
            <text x={4} y={graph.top + graph.height - 5}>{speed(shape.top)} top</text>
          </>}
          <Jobs span={over} top={19} />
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

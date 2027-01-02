import { keys } from "./keys";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useActivity, useAssetEvents, useNow, useTrails, type Asset, type Fix } from "./core";
import { clock, minute, span, speed, ticksOf, taskName } from "./format";
import { fixAt } from "./map";
import { shared } from "./moves";
import { useUi } from "./ui";
import { silences, timeOf, useTimings } from "./work";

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
  const [first, value] = shown[0]!, [last] = shown.at(-1)!;
  const dot = shown.length === 1 ? { cx: first, cy: y(value) } : undefined;
  return { top: peak, dot, line: "M" + points.join("L"), area: `M${first},${base}L${points.join("L")}L${last},${base}Z` };
}

export function useDimension(axis: "width" | "height", initial: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(initial);
  useLayoutEffect(() => {
    const box = ref.current!;
    setSize(axis === "width" ? box.clientWidth : box.clientHeight);
    const watch = new ResizeObserver(([entry]) => setSize(entry!.contentRect[axis]));
    watch.observe(box);
    return () => watch.disconnect();
  }, [axis]);
  return [ref, size] as const;
}

/** The stretch of time a chart covers, and the instant the pointer reads. The map's Timeline and the Asset screen share it. */
export function useSpan(asset: Asset) {
  const trail = useTrails(t => t[asset.id]);
  const first = useActivity(a => a.events[0]);
  const events = useAssetEvents(asset.id);
  const now = useNow();
  const at = useUi(u => u.at);
  const [box, width] = useDimension("width", 600);
  const [range, setRange] = useState<keyof typeof ranges>("Run");
  const [hover, setHover] = useState<number>();
  const start = trail?.[0]?.time ?? (first ? timeOf(first) : now);
  const from = Math.max(start, now - ranges[range]);
  const scale = width / Math.max(1000, now - from);
  const x = useCallback((time: number) => (time - from) * scale, [from, scale]);
  const time = (event: PointerEvent) => {
    const left = event.currentTarget.getBoundingClientRect().left;
    return Math.round(Math.min(now, Math.max(from, from + (event.clientX - left) / scale)));
  };
  const stages = useTimings(asset.id);
  const timings = useMemo(() => [...stages.values()], [stages]);
  const gaps = useMemo(() => silences(events), [events]);
  return {
    trail, now, at, box, width, range, setRange, hover, start, from, timings, x, reading: hover ?? at,
    ticks: ticksOf(from, now - 34 / scale, 74 / scale), gaps,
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
        : <><b>{clock(at)}</b><button className="text-button" onClick={() => useUi.setState({ at: undefined })}>Back to live</button><span>{span(now - at)} ago</span></>}
      {children}
      <div className="ranges" {...shared("asset", asset.id, "ranges")} role="group" aria-label="Time range">
        {keys(ranges).map(r => <button key={r} aria-pressed={r === range} onClick={() => setRange(r)}>{r}</button>)}
      </div>
    </header>
  );
}

export function TaskBars({ span: { timings, x, now }, top }: { span: Span; top: number }) {
  return timings.map(timing => {
    if (timing.startedAt === undefined) return null;
    const left = Math.max(0, x(timing.startedAt)), end = x(timing.endedAt ?? now);
    return end > 0 && (
      <g key={timing.id} className="job" data-end={timing.end}>
        <rect x={left} width={Math.max(3, end - left)} y={top} height={17} />
        {end - left > 46 && <text x={left + 6} y={top + 12}>{taskName(timing)}</text>}
      </g>
    );
  });
}

export function TimeGrid({ span, height, lanes, children }: {
  span: Span; height: number; lanes?: { axis: number; lines: number[] }; children: ReactNode;
}) {
  const { width, now, x, ticks: { step, ticks }, gaps, at, hover } = span;
  const [top, text, gap] = lanes ? [lanes.axis, 13, lanes.axis] : [14, 11, 16];
  const label = step < 60_000 ? clock : minute;
  return (
    <svg width={width} height={height}>
      {ticks.map(t => <g key={t}><line className="tick" x1={x(t)} x2={x(t)} y1={top} y2={height} /><text x={x(t) + 4} y={text}>{label(t)}</text></g>)}
      {lanes?.lines.map(y => <line className="lane-edge" key={y} x2={width} y1={y + 0.5} y2={y + 0.5} />)}
      {gaps.map(({ from, to }) => {
        const left = Math.max(0, x(from));
        return <rect className="gap" key={from} x={left} width={Math.max(2, x(to ?? now) - left)} y={gap} height={height - gap} />;
      })}
      {children}
      {at !== undefined && <line className="pin" x1={x(at)} x2={x(at)} y1={0} y2={height} />}
      {hover !== undefined && <line className="hover" x1={x(hover)} x2={x(hover)} y1={top} y2={height} />}
    </svg>
  );
}

export function Timeline({ asset }: { asset: Asset }) {
  const over = useSpan(asset);
  const { trail, reading, box, width, hover, from, x, pointer } = over;
  const following = useUi(u => u.follow === asset.id);
  const shape = useMemo(() => trail && graphOf(trail, x, from, width), [trail, x, from, width]);
  const fix = reading !== undefined && trail ? fixAt(trail, reading) : undefined;

  return (
    <section className="timeline" aria-label="Timeline">
      <SpanHead asset={asset} span={over}>
        {following && <button className="text-button" onClick={() => useUi.setState({ follow: undefined })}>Stop following</button>}
      </SpanHead>
      <div className="track" ref={box} {...pointer}>
        <TimeGrid span={over} height={graph.top + graph.height}>
          {shape && <>
            <g {...shared("asset", asset.id, "chart")}>
              {shape.dot ? <circle className="speed" {...shape.dot} r={2} /> : <><path className="area" d={shape.area} /><path className="speed" d={shape.line} /></>}
            </g>
            <text x={4} y={graph.top + graph.height - 5}>{speed(shape.top)} top</text>
          </>}
          <TaskBars span={over} top={19} />
        </TimeGrid>
        {hover !== undefined && fix && (
          <output style={{ transform: `translateX(${Math.min(width - 128, x(hover) + 6)}px)` }}>{clock(hover)}  {speed(fix.speed)}</output>
        )}
      </div>
    </section>
  );
}

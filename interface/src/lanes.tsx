// What one Asset did over the Run, one lane under another on the same time axis.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { desk, report, useCurrentFix, useNow, usePicture, useTrails, type Asset, type Fix, type Sighting } from "./core";
import { age, clock, meters, minute, speed, whole } from "./format";
import { colors, sightingSymbol } from "./map/symbols";
import { sampler, useHeights } from "./map/tiles";
import { shared } from "./moves";
import { Mark, partOf } from "./panels/list";
import { openReports, useReports } from "./seen";
import { idOf, timeOf, titleOf, whereabouts } from "./sightings";
import { battery, taskName } from "./state";
import { Jobs, SpanHead, useSpan, type Span } from "./timeline";
import { useUi, type Selected } from "./ui";

type Reading = { time: number; value: number };
type Lane = {
  name: string; now?: string; note?: string; tone?: "bad" | "warn"; line: Reading[]; low: number; high: number; format(value: number): string; tick?(value: number): string;
  /** The ground below something in the air. */
  ground?: Reading[]; limit?: [string, number];
};
const row = { axis: 20, tasks: 30, seen: 48, least: 74 };

const before = (line: Reading[], time: number) => line.findLast(r => r.time <= time);
const peak = (line: Reading[]) => line.reduce((high, r) => Math.max(high, r.value), -Infinity);
/** Round values between two others, about three of them. */
function steps(low: number, high: number) {
  const rough = (high - low) / 3, unit = 10 ** Math.floor(Math.log10(rough));
  const step = unit * [1, 2, 5, 10].find(n => n * unit >= rough)!;
  const values: number[] = [];
  for (let value = Math.ceil(low / step) * step; value <= high; value += step) values.push(value);
  return values;
}
/** One value for every two pixels, and the last one before the chart starts. The highest wins, so a short sprint stays visible. */
function thin(line: Reading[], from: number, x: Span["x"]) {
  const first = Math.max(0, line.findLastIndex(r => r.time <= from));
  const columns = new Map<number, number>();
  for (const { time, value } of line.slice(first)) {
    const column = Math.round(x(time) / 2) * 2;
    columns.set(column, Math.max(columns.get(column) ?? -Infinity, value));
  }
  return [...columns];
}

/** Charge over the Run. Core answers for one moment at a time, so this asks for sixty of them and adds what arrives live. */
const charges = new Map<string, Reading[]>(); // Kept, so an Asset opened again shows its line at once.
function useCharge(asset: Asset, trail?: Fix[]) {
  const [line, setLine] = useState(() => charges.get(asset.id) ?? []);
  const latest = report(asset, "battery");
  const start = trail?.[0]?.time;
  const add = (found: ReturnType<typeof report<"battery">>[]) => setLine(known => {
    const all = new Map(known.map(r => [r.time, r]));
    for (const one of found) if (one) all.set(Date.parse(one.measuredAt), { time: Date.parse(one.measuredAt), value: one.percentage });
    const sorted = [...all.values()].sort((a, b) => a.time - b.time);
    charges.set(asset.id, sorted);
    return sorted;
  });
  useEffect(() => {
    if (!start || !asset.description.reports.includes("battery")) return;
    const part = (Date.now() - start) / 60;
    let open = true;
    void Promise.all(Array.from({ length: 60 }, (_, i) =>
      desk.stateAt(asset.id, new Date(start + part * (i + 1)).toISOString()).then(state => report(state.asset, "battery"), () => undefined),
    )).then(found => { if (open) add(found); });
    return () => { open = false; };
  }, [asset.id, start]);
  useEffect(() => add([latest]), [latest?.measuredAt, latest?.percentage]);
  return line;
}

/** The height of the ground along a trail, about once every six pixels. */
function useGroundAlong(trail: Fix[] | undefined, from: number, now: number, width: number) {
  const known = useHeights();
  const spots = useMemo(() => {
    const apart = ((now - from) / width) * 6;
    let last = -Infinity;
    return (trail ?? []).filter(({ time }, i) => time >= from - apart && (time - last >= apart || i === trail!.length - 1) && (last = time));
  }, [trail, from, width]);
  useEffect(() => { if (spots.length) void sampler.prepare!(spots.map(p => [p.longitude, p.latitude]), new AbortController().signal); }, [spots]);
  return useMemo(() => spots.flatMap(({ time, longitude, latitude }): Reading[] => {
    const value = sampler.sample(longitude, latitude);
    return value === null ? [] : [{ time, value }];
  }), [spots, known]);
}

function useLanes(asset: Asset, span: Span): Lane[] {
  const { trail, from, now, width } = span;
  const fix = useCurrentFix(asset.id);
  const charge = useCharge(asset, trail);
  const ground = useGroundAlong(trail, from, now, width);
  const speeds = useMemo(() => (trail ?? []).flatMap(({ time, speed }) => speed === undefined ? [] : [{ time, value: speed }]), [trail]);
  const heights = useMemo(() => (trail ?? []).flatMap(({ time, altitude }) => altitude === undefined ? [] : [{ time, value: altitude }]), [trail]);
  const topSpeed = useMemo(() => peak(speeds), [speeds]);
  const highest = useMemo(() => peak(heights), [heights]);
  const { type, reports, limits: { maxAltitude } } = asset.description;
  const lanes: Lane[] = [];
  if (type !== "sensor") lanes.push({ name: "Speed", now: fix && speed(fix.speed), line: speeds, low: 0, high: Math.max(1, topSpeed) * 1.1, format: speed, tick: value => whole(value) + " m/s" });
  if (type !== "sensor" && ground.length > 1) {
    const below = ground.at(-1)!.value, floor = Math.min(...ground.map(r => r.value));
    const roof = Math.max(peak(ground), highest, maxAltitude ?? -Infinity);
    const spare = Math.max(10, (roof - floor) * 0.12); // One that never moved still gets a scale.
    const range = { low: floor - spare, high: roof + spare, format: meters };
    const altitude = fix?.altitude;
    if (heights.length) lanes.push({
      name: "Altitude", line: heights, ground, ...range,
      now: altitude === undefined ? undefined : meters(altitude),
      note: altitude === undefined ? undefined : meters(altitude - below) + " above ground",
      ...(maxAltitude !== undefined && { limit: ["Ceiling " + meters(maxAltitude), maxAltitude] }),
    });
    else lanes.push({ name: "Ground", now: meters(below), line: ground, ground, ...range });
  }
  if (reports.includes("battery")) {
    const left = battery(asset);
    lanes.push({ name: "Battery", now: left?.text, tone: left?.tone, line: charge, low: 0, high: 106, format: value => whole(value) + "%" });
  }
  return lanes;
}

function Chart({ id, lane: { name, line, ground, limit, low, high, format, tick = format }, span: { from, x, width }, top, height }: { id: string; lane: Lane; span: Span; top: number; height: number }) {
  const y = (value: number) => top + 8 + (1 - (value - low) / (high - low)) * (height - 14);
  const base = top + height - 6;
  const path = (points: [number, number][]) => "M" + points.map(([left, value]) => `${left},${y(value).toFixed(1)}`).join("L");
  const under = (points: [number, number][]) => `${path(points)}L${points.at(-1)![0]},${base}L${points[0][0]},${base}Z`;
  const points = useMemo(() => thin(line, from, x), [line, from, x]);
  const land = useMemo(() => ground && thin(ground, from, x), [ground, from, x]);
  const end = points.at(-1);
  return (
    <g>
      {land && land.length > 1 && <path className="land" d={under(land)} />}
      {steps(low, high).map(value => <line className="tick" key={value} x2={width} y1={y(value)} y2={y(value)} />)}
      {limit && <g className="limit"><line x2={width} y1={y(limit[1])} y2={y(limit[1])} /><text x={width - 6} y={y(limit[1]) + 13} textAnchor="end">{limit[0]}</text></g>}
      {points.length > 1 && <g {...(name === "Speed" && shared("asset", id, "chart"))}>{!ground && <path className="area" d={under(points)} />}<path className="speed" d={path(points)} /></g>}
      {steps(low, high).map(value => value > low && <text key={value} x={5} y={y(value) + 4}>{tick(value)}</text>)}
      {end && <circle className="end-dot" cx={Math.min(width - 4, end[0])} cy={y(end[1])} r={3.5} />}
    </g>
  );
}

function SeenName({ sighting }: { sighting: Sighting }) {
  const now = useNow();
  const { location, confidence } = sighting.measurement;
  const item: Selected = { type: "sighting", id: idOf(sighting) };
  return (
    <button className="lane-name seen-name" style={{ height: row.seen }} title="Open on the map" onClick={() => useUi.getState().select(item)}>
      <span><Mark item={item} sidc={sightingSymbol(sighting).sidc} /><b className="cap" {...partOf(item, "name")}>{titleOf(sighting)}</b><span className="end" {...partOf(item, "age")}>{age(now - timeOf(sighting))}</span></span>
      <span><span {...partOf(item, "where")}>{whereabouts(location)}</span><span className="end" {...partOf(item, "confidence")}>{confidence !== undefined && Math.round(confidence * 100) + "%"}</span></span>
    </button>
  );
}

export function Lanes({ asset }: { asset: Asset }) {
  const span = useSpan(asset);
  const { from, now, at, hover, width, box, x, gaps, jobs, pointer, ticks: { step, ticks } } = span;
  const lanes = useLanes(asset, span);
  const sightings = usePicture(p => p.sightings);
  const own = useMemo(() => sightings.filter(s => s.measurement.sourceId === asset.id), [sightings, asset.id]);
  const reports = useReports();
  useEffect(() => own.forEach(openReports), [own.map(idOf).join()]);
  const frame = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(500);
  useLayoutEffect(() => {
    setRoom(frame.current!.clientHeight);
    const watch = new ResizeObserver(([entry]) => setRoom(entry.contentRect.height));
    watch.observe(frame.current!);
    return () => watch.disconnect();
  }, []);

  const tasks = asset.description.commands.length ? row.tasks : 0;
  const seen = row.axis + tasks;
  const each = Math.floor(Math.min(lanes.length > 1 ? 260 : 150, Math.max(row.least, (room - seen - own.length * row.seen - 8) / lanes.length)));
  const top = (index: number) => row.axis + tasks + index * each;
  const total = top(lanes.length) + own.length * row.seen;
  const reading = hover ?? at;
  const beside = reading === undefined ? {} : x(reading) > width - 96 ? { right: width - x(reading) + 7 } : { left: x(reading) + 7 };
  const job = reading !== undefined && jobs.find(j => j.startedAt !== undefined && j.startedAt <= reading && reading <= (j.endedAt ?? now));

  return (
    <section className="lanes" aria-label="Over the Run">
      <SpanHead asset={asset} span={span} />
      <div className="lanes-frame" ref={frame}>
        <div>
          <div className="lane-name" style={{ height: row.axis }} />
          {tasks > 0 && <div className="lane-name" style={{ height: tasks }}><span>Tasks</span></div>}
          {lanes.map(({ name, now, note, tone }) => (
            <div className="lane-name" key={name} style={{ height: each }}><span {...shared("asset", asset.id, name, "label")}>{name}</span><strong data-tone={tone} {...shared("asset", asset.id, name)}>{now}</strong>{note && <span>{note}</span>}</div>
          ))}
          {own.map(sighting => <SeenName key={idOf(sighting)} sighting={sighting} />)}
        </div>
        <div className="track" ref={box} {...pointer}>
          <svg width={width} height={total}>
            {ticks.map(t => <g key={t}><line className="tick" x1={x(t)} x2={x(t)} y1={row.axis} y2={total} /><text x={x(t) + 4} y={13}>{step < 60_000 ? clock(t) : minute(t)}</text></g>)}
            {[...tasks ? [row.axis] : [], ...lanes.map((_, i) => top(i)), ...own.map((_, i) => top(lanes.length) + i * row.seen)].map(y => <line className="lane-edge" key={y} x2={width} y1={y + 0.5} y2={y + 0.5} />)}
            {gaps.map(({ from: a, to }) => <rect className="gap" key={a} x={Math.max(0, x(a))} width={Math.max(2, x(to ?? now) - Math.max(0, x(a)))} y={row.axis} height={total - row.axis} />)}
            {tasks > 0 && <Jobs span={span} top={row.axis + 7} />}
            {lanes.map((lane, i) => <Chart key={lane.name} id={asset.id} lane={lane} span={span} top={top(i)} height={each} />)}
            {own.map((sighting, i) => {
              const marks = new Set((reports[idOf(sighting)] ?? [sighting]).filter(r => timeOf(r) >= from).map(r => Math.round(x(timeOf(r)) / 3) * 3));
              return <g key={idOf(sighting)} fill={colors[sightingSymbol(sighting).affiliation]} opacity={0.75}>{[...marks].map(left => <rect key={left} x={Math.min(width - 2, left)} y={top(lanes.length) + i * row.seen + 16} width={2} height={16} />)}</g>;
            })}
            {at !== undefined && <line className="pin" x1={x(at)} x2={x(at)} y1={0} y2={total} />}
            {hover !== undefined && <line className="hover" x1={x(hover)} x2={x(hover)} y1={row.axis} y2={total} />}
          </svg>
          {reading !== undefined && <>
            <output style={{ ...beside, top: 1 }}>{clock(reading)}</output>
            {job && <output style={{ ...beside, top: row.axis + 6 }}>{taskName(job.action)} {job.id}</output>}
            {lanes.map(({ name, line, format }, i) => {
              const value = before(line, reading);
              return value && <output key={name} style={{ ...beside, top: top(i) + 6 }}>{format(value.value)}</output>;
            })}
          </>}
        </div>
      </div>
    </section>
  );
}
/** The readings the lanes already show. */
export const inLanes = ({ description }: Asset) => description.type === "sensor" ? ["Battery"] : ["Battery", "Speed", "Altitude", "Above ground", "Ground"];

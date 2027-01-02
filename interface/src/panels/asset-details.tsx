import { Crosshair, LocateFixed, Maximize2 } from "lucide-react";
import { actionsFor, useQueue } from "../commands";
import { useEffect, useMemo, useReducer, useState, type ReactNode } from "react";
import { assetOf, desk, report, useAsset, useAssetEvents, useCurrentFix, useActivity, useNow, useMay, usePicture, useTrails, type Asset, type Task } from "../core";
import { clock, coordinates, degrees, meters, reportAge, speed, taskName } from "../format";
import type { Point } from "../geo";
import { fixAt, type MapView } from "../map";
import { assetSymbol } from "../map/symbols";
import { shared } from "../moves";
import { battery, contactName, doing, pauseOf, typeName } from "../state";
import { useUi, type Selected } from "../ui";
import { ask, timeOf } from "../work";
import { linesOf } from "./activity";
import { Confirm, Head, Mark, partOf } from "./list";
import { Queue } from "./queue";

// Battery and camera readings can change in the live record or arrive separately as late reports.
function readingAt(r: Asset["reports"][number], at: number) {
  return (r.report === "battery" || r.report === "camera") && Date.parse(r.measuredAt) <= at;
}

/** Core's picture of the Asset at the inspected instant. */
function useThen(asset: Asset) {
  const at = useUi(u => u.at);
  const run = usePicture(p => p.run);
  const [revision, refresh] = useReducer(n => n + 1, 0);
  const [then, setThen] = useState<{ run: string; at: number; asset: Asset; tasks: Task[] }>();
  const readings = at !== undefined && JSON.stringify(asset.reports.filter(r => readingAt(r, at)));

  useEffect(() => {
    if (at === undefined) return;
    const stopEvents = useActivity.subscribe(({ batch }) => {
      if (batch?.events.some(e => assetOf(e) === asset.id && timeOf(e) <= at)) refresh();
    });
    const stopReports = desk.watchLateReport(asset.id, late => {
      if (!("region" in late) && readingAt(late.measurement, at)) refresh();
    });
    return () => { stopEvents(); stopReports(); };
  }, [asset.id, at]);

  useEffect(() => {
    if (at === undefined) return setThen(undefined);
    let current = true;
    const timer = setTimeout(async () => {
      const state = await desk.stateAt(asset.id, new Date(at).toISOString()).catch(() => undefined);
      if (state && current) setThen({ run, at, ...state });
    }, 60);
    return () => { current = false; clearTimeout(timer); };
  }, [run, asset.id, at, revision, readings]);
  return then?.run === run && then.asset.id === asset.id && then.at === at ? then : undefined;
}

const heights = new Map<string, number>(); // Kept, so another screen shows the height at once.
function useGround(point?: Point) {
  const key = point && [point.latitude.toFixed(4), point.longitude.toFixed(4)].join();
  const [reading, setReading] = useState<{ key: string; height?: number }>();
  useEffect(() => {
    if (!key) return;
    const [lat, lon] = key.split(",");
    let current = true;
    void desk.heightAt({ latitude: Number(lat), longitude: Number(lon) }).catch(() => undefined).then(height => {
      if (height !== undefined) heights.set(key, height);
      if (current) setReading({ key, height });
    });
    return () => { current = false; };
  }, [key]);
  if (!key) return;
  return reading?.key === key ? reading.height : heights.get(key);
}

/** Land asks first, because the Asset comes down wherever it is. */
function Land({ asset }: { asset: Asset }) {
  const may = useMay("operator");
  const { count, replace, note } = useQueue(asset);
  const last = asset.wantedQueue.at(-1);
  const before = count > 0 && last && desk.task(last);
  const close = () => useUi.setState({ landing: undefined });
  const land = (doItNow: boolean) => {
    close();
    void ask({ type: "command", assetId: asset.id, action: { command: "land" }, ...(doItNow && { doItNow: true as const }) });
  };
  return (
    <Confirm label="Land" cancel={close}
      question={<>Land {asset.name} {before ? `after ${taskName(before)}` : "right where it is"}?</>}>
      <button className="primary" disabled={!may} onClick={() => land(false)}>{before ? "Add to queue" : "Land"}</button>
      {before && <button disabled={!may} onClick={() => land(true)}>{replace}</button>}
      {note && <p className="note">{note}</p>}
    </Confirm>
  );
}

export function Commands({ asset }: { asset: Asset }) {
  const may = useMay("operator");
  useUi(u => u.picking);
  const landing = useUi(u => u.landing === asset.id);
  const actions = actionsFor(asset);
  if (!actions.length) return null;
  if (landing) return <Land asset={asset} />;
  return (
    <div className="commands">
      {actions.map(({ text, pressed, waiting, off, run }, i) => (
        <button key={i} {...shared("asset", asset.id, "command", text)} disabled={!may} data-off={off} data-waiting={waiting} aria-pressed={pressed}
          title={off ? `${asset.name} says it cannot do this right now. You can still send it.` : undefined} onClick={e => { if (e.detail <= 1) run(); }}>{text}</button>
      ))}
    </div>
  );
}

function position(point: Point) {
  const [latitude, longitude] = coordinates(point);
  return <>{latitude}, <span className="longitude">{longitude}</span></>;
}

/** What the Asset reports now, beside what it reported at the inspected instant. */
export function Readings({ asset, view, without = [] }: { asset: Asset; view: MapView; /** Rows shown elsewhere. */ without?: string[] }) {
  const now = useNow();
  const at = useUi(u => u.at);
  const then = useThen(asset);
  const trail = useTrails(t => t[asset.id]);
  const fix = useCurrentFix(asset.id);
  const gateway = usePicture(p => p.gateways.find(g => g.assetIds.includes(asset.id)));
  const past = at !== undefined && trail?.length ? fixAt(trail, at) : undefined;
  const terrain = !without.includes(fix?.altitude === undefined ? "Ground" : "Above ground");
  const ground = useGround(terrain ? fix : undefined);
  const groundThen = useGround(terrain ? past : undefined);
  const { reports, settings } = asset.description;
  const camera = report(asset, "camera"), cameraThen = then && report(then.asset, "camera");
  const taskOf = (task?: Task) => task ? taskName(task) : "None";
  const measured = (kind: "position" | "battery" | "camera" | "setting") => {
    const r = report(asset, kind);
    return r && reportAge(now, r.measuredAt);
  };
  const aim = (c?: typeof camera) => c && `${degrees(c.orientation.bearing)}, ${Math.abs(c.orientation.elevation)}° ${c.orientation.elevation < 0 ? "down" : "up"}`;

  const rows: [string, ReactNode, ReactNode, string?, ("bad" | "warn")?][] = [];
  rows.push(["Contact", asset.contact.status === "yes" ? "Via " + gateway?.name : contactName[asset.contact.status],
    then && contactName[then.asset.contact.status], undefined, asset.contact.status === "no" ? "bad" : undefined]);
  if (asset.catchingUp) rows.push(["History", "Catching up", undefined, undefined, "warn"]);
  if (asset.description.commands.length) rows.push(["Task", taskOf(asset.running && desk.task(asset.running.taskId)), then && taskOf(then.tasks.find(t => t.id === then.asset.running?.taskId))]);
  if (fix) {
    rows.push(["Position", position(fix), past && position(past), measured("position")]);
    if (fix.altitude !== undefined) {
      rows.push(["Altitude", meters(fix.altitude), past?.altitude !== undefined && meters(past.altitude), measured("position")]);
      rows.push(["Above ground", ground === undefined ? "Unknown" : meters(fix.altitude - ground), past?.altitude !== undefined && groundThen !== undefined && meters(past.altitude - groundThen)]);
    } else rows.push(["Ground", ground === undefined ? "Unknown" : meters(ground), past && groundThen !== undefined && meters(groundThen)]);
    if (asset.description.type !== "sensor") rows.push(["Speed", speed(fix.speed), past && speed(past.speed)]);
    if (fix.heading !== undefined) rows.push(["Heading", degrees(fix.heading), past?.heading !== undefined && degrees(past.heading)]);
  } else if (trail?.length) {
    // Core kept the Positions on the trail but none qualified for the live marker.
    rows.push(["Position", "Clock ahead", undefined, undefined, "warn"]);
  }
  if (reports.includes("battery")) {
    const charge = battery(asset);
    rows.push(["Battery", charge?.text, then && battery(then.asset)?.text, measured("battery"), charge?.tone]);
  }
  if (reports.includes("camera")) rows.push(["Camera", aim(camera), aim(cameraThen), measured("camera")]);
  if (settings.includes("pause")) {
    const onOff = (value?: boolean) => value === undefined ? "Not reported" : value ? "On" : "Off";
    rows.push(["Pause", onOff(pauseOf(asset).reported), then && onOff(pauseOf(then.asset).reported), measured("setting")]);
  }

  return (
    <table className="readings" data-then={at !== undefined}>
      {at !== undefined && (
        <thead><tr><th /><th>Now</th><th><button onClick={() => past && view.goTo(past)}>{clock(at)}</button></th></tr></thead>
      )}
      <tbody>
        {rows.filter(([key]) => !without.includes(key)).map(([key, value, before, freshness, tone]) => (
          <tr key={key}>
            <th scope="row" {...shared("asset", asset.id, key, "label")}>{key}</th>
            <td data-tone={tone} {...shared("asset", asset.id, key)}>{value || "Not reported"}</td>
            {at === undefined ? <td className="end">{freshness}</td> : <td className="then">{before || ""}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function History({ asset }: { asset: Asset }) {
  const events = useAssetEvents(asset.id);
  const at = useUi(u => u.at);
  const [picked, setPicked] = useState<number>();
  const lines = useMemo(() => linesOf(events, () => "").slice(0, 200), [events]);
  return (
    <section className="history">
      <h3 {...shared("asset", asset.id, "history-heading")}>History</h3>
      {lines.map(({ index, time, line }) => (
        <button className="row event-row" key={index} {...shared("asset", asset.id, "event", index)} aria-pressed={at === time && picked === index} onClick={() => { setPicked(index); useUi.setState({ at: time }); }}>
          <time>{clock(time)}</time>
          <span data-tone={line.tone}>{line.text}</span>
        </button>
      ))}
    </section>
  );
}

export function AssetDetails({ id, view }: { id: string; view: MapView }) {
  const asset = useAsset(id);
  const fix = useCurrentFix(id);
  const following = useUi(u => u.follow === id);
  if (!asset) return null;
  const state = doing(asset, fix);
  const item: Selected = { type: "asset", id };
  return (
    <>
      <Head item={item} mark={<Mark item={item} sidc={assetSymbol(asset).sidc} />} name={asset.name}
        state={<span data-tone={state.tone} {...partOf(item, "state")}>{state.text}</span>} kind={typeName[asset.description.type] + " " + asset.id}
        tools={<>
          <button className="icon-button" title="Open full screen" onClick={() => useUi.getState().go("asset", item)}><Maximize2 /></button>
          <button className="icon-button" title="Center on map" onClick={() => fix && view.look(fix)}><Crosshair /></button>
          <button className="icon-button" title="Follow" aria-pressed={following}
            onClick={() => useUi.getState().go("map", undefined, () => useUi.setState({ follow: following ? undefined : asset.id }))}><LocateFixed /></button>
        </>} />
      <Commands asset={asset} />
      <div className="scroll">
        <Readings asset={asset} view={view} />
        {asset.description.commands.length > 0 && <Queue asset={asset} />}
        <History asset={asset} />
      </div>
    </>
  );
}

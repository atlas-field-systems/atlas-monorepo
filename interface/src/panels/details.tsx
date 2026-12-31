import { Crosshair, LocateFixed, Maximize2 } from "lucide-react";
import { actionsFor, queueFor } from "../commands";
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { desk, report, useAsset, useCurrentFix, useEvents, useNow, usePicture, useTrails, type Asset, type Task } from "../core";
import { describe } from "../describe";
import { age, clock, coordinates, degrees, distance, meters, place, reportAge, speed, whole } from "../format";
import { areaOf, metres, type Point } from "../geo";
import { fixAt, type MapView } from "../map";
import { assetSymbol, sightingSymbol } from "../map/symbols";
import { shared } from "../moves";
import { openReports, useReports, useSeen } from "../seen";
import { battery, doing, pauseOf, taskName, typeName } from "../state";
import { idOf, landingOf, sensorName, size, spotOf, timeOf as seenAt, titleOf } from "../sightings";
import type { SourceId } from "../system";
import { useTracks } from "../tracks";
import { useUi, type Selected } from "../ui";
import { ask, assetOf, timeOf } from "../work";
import { useNames, useTaskNames } from "./activity";
import { DrawingDetails, FeatureDetails } from "./shapes";
import { Facts, Head, Mark, partOf } from "./list";
import { ObservationTab } from "./observations";
import { Queue } from "./queue";
import { DeviceDetails, GatewayDetails, PluginDetails, SourceDetails } from "./system";

function useOnline() { return usePicture(p => p.status === "live"); }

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
    const stopEvents = useEvents.subscribe((events, old) => {
      if (events.slice(old.length).some(e => assetOf(e) === asset.id && timeOf(e) <= at)) refresh();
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
export function useGround(point?: { latitude: number; longitude: number }) {
  const key = point && [point.latitude.toFixed(4), point.longitude.toFixed(4)].join();
  const [reading, setReading] = useState<{ key: string; height?: number }>();
  useEffect(() => {
    if (!key) return;
    const [latitude, longitude] = key.split(",").map(Number);
    let current = true;
    desk.heightAt({ latitude, longitude }).catch(() => undefined).then(height => {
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
  const live = useOnline();
  const tasks = usePicture(p => p.tasks);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current!.focus(), []);
  const { count, replace, note } = queueFor(asset, tasks);
  const before = count > 0 && tasks.find(t => t.id === asset.wantedQueue.at(-1));
  const close = () => useUi.setState({ landing: undefined });
  const land = (doItNow: boolean) => {
    close();
    void ask({ type: "command", assetId: asset.id, action: { command: "land" }, ...(doItNow && { doItNow: true as const }) });
  };
  return (
    <div className="commands" role="alertdialog" aria-label="Land" onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <p>Land {asset.name} {before ? `after ${taskName(before.action)} ${before.id}` : "right where it is"}?</p>
      <button ref={cancel} onClick={close}>Cancel</button>
      <button className="primary" disabled={!live} onClick={() => land(false)}>{before ? "Add to queue" : "Land"}</button>
      {before && <button disabled={!live} onClick={() => land(true)}>{replace}</button>}
      {note && <p className="note">{note}</p>}
    </div>
  );
}

export function Commands({ asset }: { asset: Asset }) {
  const live = useOnline();
  useUi(u => u.picking);
  const landing = useUi(u => u.landing === asset.id);
  const actions = actionsFor(asset);
  if (!actions.length) return null;
  if (landing) return <Land asset={asset} />;
  return (
    <div className="commands">
      {actions.map(({ text, pressed, waiting, off, run }, i) => (
        <button key={i} {...shared("asset", asset.id, "command", text)} disabled={!live} data-off={off} data-waiting={waiting} aria-pressed={pressed}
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
  const tasks = usePicture(p => p.tasks);
  const gateway = usePicture(p => p.gateways.find(g => (g.assetIds as string[]).includes(asset.id)));
  const past = at !== undefined && trail?.length ? fixAt(trail, at) : undefined;
  const ground = useGround(fix);
  const groundThen = useGround(past);
  const { reports, settings } = asset.description;
  const camera = report(asset, "camera"), cameraThen = then && report(then.asset, "camera");
  const flying = fix?.altitude !== undefined;
  const taskOf = (a: Asset, all: Task[]) => {
    const running = all.find(t => t.id === a.running?.taskId);
    return running ? taskName(running.action) + " " + running.id : "None";
  };
  const measured = (kind: "position" | "battery" | "camera" | "setting") => {
    const r = report(asset, kind);
    return r && reportAge(now, r.measuredAt);
  };
  const aim = (c?: typeof camera) => c && `${degrees(c.orientation.bearing)}, ${Math.abs(c.orientation.elevation)}° ${c.orientation.elevation < 0 ? "down" : "up"}`;

  const rows: [string, ReactNode, ReactNode, string?, ("bad" | "warn")?][] = [];
  rows.push(["Contact", asset.contact.status === "yes" ? "Via " + gateway?.name : asset.contact.status === "no" ? "Lost" : "Unknown",
    then && (then.asset.contact.status === "yes" ? "Yes" : "Lost"), undefined, asset.contact.status === "no" ? "bad" : undefined]);
  if (asset.catchingUp) rows.push(["History", "Catching up", undefined, undefined, "warn"]);
  if (asset.description.commands.length) rows.push(["Task", taskOf(asset, tasks), then && taskOf(then.asset, then.tasks)]);
  if (fix) {
    rows.push(["Position", position(fix), past && position(past), measured("position")]);
    if (flying) {
      rows.push(["Altitude", meters(fix.altitude!), past?.altitude !== undefined && meters(past.altitude), measured("position")]);
      rows.push(["Above ground", ground !== undefined && meters(fix.altitude! - ground), past?.altitude !== undefined && groundThen !== undefined && meters(past.altitude - groundThen)]);
    } else rows.push(["Ground", ground !== undefined && meters(ground), past && groundThen !== undefined && meters(groundThen)]);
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
  const events = useEvents();
  const at = useUi(u => u.at);
  const taskOf = useTaskNames();
  const [picked, setPicked] = useState<number>();
  const lines = useMemo(() => events
    .filter(e => assetOf(e) === asset.id)
    .map((event, index) => ({ index, time: timeOf(event), line: describe(event, () => "", taskOf) as { text: string; tone?: "bad" | "warn" } }))
    .filter(({ line }) => line)
    .sort((a, b) => a.time - b.time).reverse().slice(0, 200), [events, asset.id, taskOf]);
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

function AssetDetails({ asset, view }: { asset: Asset; view: MapView }) {
  const tasks = usePicture(p => p.tasks);
  const fix = useCurrentFix(asset.id);
  const following = useUi(u => u.follow === asset.id);
  const state = doing(asset, tasks, fix);
  const item: Selected = { type: "asset", id: asset.id };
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

function SightingDetails({ id, view }: { id: string; view: MapView }) {
  const latest = usePicture(p => p.sightings.find(s => idOf(s) === id));
  const sighting = useSeen(seen => seen.find(s => idOf(s) === id)) ?? latest;
  const source = useAsset(sighting?.measurement.sourceId);
  const names = useNames();
  const now = useNow();
  const reports = useReports(all => all[id]);
  useEffect(() => { if (latest) openReports(latest); }, [id, !latest]);
  if (!sighting) return null;
  const { sourceId, classification, location, confidence, sensor, velocity, note } = sighting.measurement;
  const spot = spotOf(location);
  const landing = landingOf(sighting);
  const item: Selected = { type: "sighting", id };
  const altitude = location.form === "point" ? location.position.altitude : location.form === "area" ? location.altitude : undefined;
  const margin = "altitudeError" in location.uncertainty && location.uncertainty.altitudeError;
  const rows: [string, ReactNode][] = [
    ["Seen by", source && <button className="text-button" onClick={() => useUi.getState().select({ type: "asset", id: source.id })}>{source.name}</button> || names(sourceId)],
    ["Sensor", sensorName[sensor]],
    ["Confidence", confidence !== undefined && Math.round(confidence * 100) + "%"],
    ["Bearing", "bearing" in location && `${degrees(location.bearing)} ± ${location.uncertainty.bearingError}°`],
    ["Elevation", location.form === "bearing" && location.elevation !== undefined && `${Math.abs(location.elevation)}° ${location.elevation < 0 ? "down" : "up"} ± ${location.uncertainty.elevationError}°`],
    ["Meets ground", landing && distance(landing.away) + " away"],
    ["Ground area", landing && size(areaOf(sighting.region.outline.coordinates))],
    ["Reach", !landing && location.form === "bearing" && "Up to " + distance(location.maxRange)],
    ["Distance", (location.form === "bearing-range" || location.form === "range") && `${distance(location.distance)} ± ${location.uncertainty.distanceError} m`],
    ["Area", location.form === "area" && size(areaOf(location.geometry.coordinates))],
    ["Edge", location.form === "area" && `± ${location.uncertainty.boundaryError} m`],
    ["Position", spot && place(spot.position)],
    ["Accuracy", spot && `± ${spot.error} m`],
    ["Altitude", altitude !== undefined && meters(altitude) + (margin ? ` ± ${margin} m` : "")],
    ["Speed", velocity && speed(Math.hypot(velocity.east, velocity.north))],
    ["Heading", velocity && degrees((Math.atan2(velocity.east, velocity.north) * 180) / Math.PI + 360)],
    ["Climb", velocity?.up !== undefined && speed(velocity.up)],
    ["First seen", reports && clock(seenAt(reports[0]))],
    ["Last seen", clock(seenAt(sighting)) + ", " + age(now - seenAt(sighting)) + " ago"],
    ["Reports", reports && whole(reports.length)],
    ["Note", note !== titleOf(sighting) && note],
  ];
  return (
    <>
      <Head item={item} mark={<Mark item={item} sidc={sightingSymbol(sighting).sidc} />} name={titleOf(sighting)}
        state={<span className="cap">{classification.affiliation ?? "unknown"}</span>} kind={"Observation " + id}
        tools={<button className="icon-button" title="Center on map" onClick={() => view.lookAt(sighting)}><Crosshair /></button>} />
      <div className="scroll"><Facts rows={rows} /></div>
    </>
  );
}

function TrackDetails({ id, view }: { id: string; view: MapView }) {
  const track = useTracks().find(t => t.id === id);
  const now = useNow();
  const all = useReports();
  if (!track) return null;
  const reports = track.from.flatMap(sighting => all[idOf(sighting)] ?? []);
  return (
    <>
      <Head item={{ type: "track", id }} mark={<Mark item={{ type: "track", id }} sidc={sightingSymbol(track.from[0]).sidc} />} name={track.kind}
        state={<span className="cap">{track.from[0].measurement.classification.affiliation ?? "unknown"}</span>} kind={track.name}
        tools={<button className="icon-button" title="Center on map" onClick={() => view.look(track.position, 700, Math.max(view.map.getZoom(), 14.5))}><Crosshair /></button>} />
      <div className="scroll">
        <Facts rows={[
          ["Position", place(track.position)],
          ["Accuracy", `± ${track.accuracy} m`],
          ["Speed", track.speed !== undefined && speed(track.speed)],
          ["First seen", reports.length > 0 && clock(Math.min(...reports.map(seenAt)))],
          ["Last seen", clock(track.time) + ", " + age(now - track.time) + " ago"],
          ["Reports", whole(reports.length)],
        ]} />
        <h3>Built from</h3>
        {track.from.map(sighting => <ObservationTab key={idOf(sighting)} sighting={sighting} />)}
      </div>
    </>
  );
}

/** What the sidebar shows once something slides over its menu. */
export function Details({ item: { type, id }, view }: { item: Selected; view: MapView }) {
  const asset = useAsset(type === "asset" ? id : undefined);
  if (asset) return <AssetDetails asset={asset} view={view} />;
  if (type === "sighting") return <SightingDetails id={id} view={view} />;
  if (type === "track") return <TrackDetails id={id} view={view} />;
  if (type === "feature") return <FeatureDetails id={id} view={view} />;
  if (type === "drawing") return <DrawingDetails id={id} view={view} />;
  if (type === "gateway") return <GatewayDetails id={id} />;
  if (type === "device") return <DeviceDetails id={id} />;
  if (type === "plugin") return <PluginDetails id={id} />;
  if (type === "source") return <SourceDetails id={id as SourceId} />;
  return null;
}

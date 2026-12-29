import { Crosshair, LocateFixed, Maximize2 } from "lucide-react";
import { actionsFor, queueFor } from "../commands";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { desk, report, useAsset, useEvents, useMotion, useNow, usePicture, useTrails, type Asset, type Task } from "../core";
import { describe } from "../describe";
import { age, clock, degrees, distance, meters, place, speed, whole } from "../format";
import { areaOf, lengthOf, metres, middleOf, type Point } from "../geo";
import { fixAt, type MapView } from "../map";
import { assetSymbol, sightingSymbol } from "../map/symbols";
import { shared } from "../moves";
import { openReports, useReports, useSeen } from "../seen";
import { battery, doing, endOf, taskName, typeName } from "../state";
import { idOf, landingOf, sensorName, size, spotOf, timeOf as seenAt, titleOf } from "../sightings";
import type { SourceId } from "../system";
import { useTracks } from "../tracks";
import { useUi, type Selected } from "../ui";
import { appliedPause, ask, assetOf, jobsOf, timeOf, type Job } from "../work";
import { useNames, useTaskNames } from "./activity";
import { FeatureMark, shapeName, sizeOf } from "./features";
import { Facts, Head, Mark, partOf } from "./list";
import { ObservationTab } from "./observations";
import { DeviceDetails, GatewayDetails, PluginDetails, SourceDetails } from "./system";

function useOnline() { return usePicture(p => p.status === "live"); }

/** Core's picture of the Asset at the inspected instant. */
function useThen(asset: Asset) {
  const at = useUi(u => u.at);
  const [then, setThen] = useState<{ at: number; asset: Asset; tasks: Task[] }>();
  useEffect(() => {
    if (at === undefined) return setThen(undefined);
    const timer = setTimeout(async () => {
      const state = await desk.stateAt(asset.id, new Date(at).toISOString()).catch(() => undefined);
      if (state && useUi.getState().at === at) setThen({ at, ...state });
    }, 60);
    return () => clearTimeout(timer);
  }, [asset.id, at]);
  return at === undefined ? undefined : then;
}

const heights = new Map<string, number>(); // Kept, so another screen shows the height at once.
export function useGround(point?: { latitude: number; longitude: number }) {
  const key = point && [point.latitude.toFixed(4), point.longitude.toFixed(4)].join();
  const [height, setHeight] = useState(() => key ? heights.get(key) : undefined);
  useEffect(() => {
    if (!key) return;
    const [latitude, longitude] = key.split(",").map(Number);
    let current = true;
    desk.heightAt({ latitude, longitude }).catch(() => undefined).then(h => { if (h !== undefined) heights.set(key, h); if (current) setHeight(h); });
    return () => { current = false; };
  }, [key]);
  return height;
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

/** What the Asset reports now, beside what it reported at the inspected instant. */
export function Readings({ asset, view, without = [] }: { asset: Asset; view: MapView; /** Rows shown elsewhere. */ without?: string[] }) {
  const now = useNow();
  const at = useUi(u => u.at);
  const then = useThen(asset);
  const trail = useTrails(t => t[asset.id]);
  const fix = useMotion(m => m[asset.id]?.last);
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
  const measured = (kind: "position" | "battery" | "camera") => {
    const r = report(asset, kind);
    return r && now - Date.parse(r.measuredAt);
  };
  const aim = (c?: typeof camera) => c && `${degrees(c.orientation.bearing)}, ${Math.abs(c.orientation.elevation)}° ${c.orientation.elevation < 0 ? "down" : "up"}`;

  const rows: [string, ReactNode, ReactNode, number?, ("bad" | "warn")?][] = [];
  rows.push(["Contact", asset.contact.status === "yes" ? "Via " + gateway?.name : asset.contact.status === "no" ? "Lost" : "Unknown",
    then && (then.asset.contact.status === "yes" ? "Yes" : "Lost"), undefined, asset.contact.status === "no" ? "bad" : undefined]);
  if (asset.description.commands.length) rows.push(["Task", taskOf(asset, tasks), then && taskOf(then.asset, then.tasks)]);
  if (fix) {
    rows.push(["Position", place(fix), past && place(past), measured("position")]);
    if (flying) {
      rows.push(["Altitude", meters(fix.altitude!), past?.altitude !== undefined && meters(past.altitude), measured("position")]);
      rows.push(["Above ground", ground !== undefined && meters(fix.altitude! - ground), past?.altitude !== undefined && groundThen !== undefined && meters(past.altitude - groundThen)]);
    } else rows.push(["Ground", ground !== undefined && meters(ground), past && groundThen !== undefined && meters(groundThen)]);
    if (asset.description.type !== "sensor") rows.push(["Speed", speed(fix.speed), past && speed(past.speed)]);
    if (fix.heading !== undefined) rows.push(["Heading", degrees(fix.heading), past?.heading !== undefined && degrees(past.heading)]);
  }
  if (reports.includes("battery")) {
    const charge = battery(asset);
    rows.push(["Battery", charge?.text, then && battery(then.asset)?.text, measured("battery"), charge?.tone]);
  }
  if (reports.includes("camera")) rows.push(["Camera", aim(camera), aim(cameraThen), measured("camera")]);
  if (settings.includes("pause")) rows.push(["Pause", appliedPause(asset) ? "On" : "Off", then && (appliedPause(then.asset) ? "On" : "Off")]);

  return (
    <table className="readings" data-then={at !== undefined}>
      {at !== undefined && (
        <thead><tr><th /><th>Now</th><th><button onClick={() => past && view.goTo(past)}>{clock(at)}</button></th></tr></thead>
      )}
      <tbody>
        {rows.filter(([key]) => !without.includes(key)).map(([key, value, before, old, tone]) => (
          <tr key={key}>
            <th scope="row" {...shared("asset", asset.id, key, "label")}>{key}</th>
            <td data-tone={tone} {...shared("asset", asset.id, key)}>{value || "Not reported"}</td>
            {at === undefined ? <td className="end">{old !== undefined && age(old)}</td> : <td className="then">{before || ""}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Steps({ job }: { job: Job }) {
  const steps: [string, number?][] = [["Sent", job.sentAt], ["Queued", job.queuedAt], ["Started", job.startedAt]];
  return (
    <ol className="steps">
      {steps.map(([name, time]) => <li key={name} data-done={time !== undefined}>{name}<time>{time !== undefined && clock(time)}</time></li>)}
    </ol>
  );
}

export function Queue({ asset }: { asset: Asset }) {
  const events = useEvents();
  const jobs = useMemo(() => jobsOf(events, asset.id), [events, asset.id]);
  const tasks = usePicture(p => p.tasks);
  const live = useOnline();
  const fix = useMotion(m => m[asset.id]?.last);
  const queue = asset.wantedQueue.map(id => tasks.find(t => t.id === id)).filter(t => t !== undefined);
  const cancelling = tasks.filter(t => t.assetId === asset.id && t.execution.cancelRequested && !asset.wantedQueue.includes(t.id));
  const trail = useTrails(t => t[asset.id]);
  let from: Point | undefined = fix;
  return (
    <section>
      <h3 {...shared("asset", asset.id, "Queue")}>Queue</h3>
      {!queue.length && !cancelling.length && <p className="quiet-line">Empty</p>}
      {[...queue, ...cancelling].map((task, i) => {
        const { action, execution } = task;
        const target = endOf(action, trail);
        const gap = from && target ? metres(from, target) : undefined;
        from = target ?? from;
        const job = jobs.find(j => j.id === task.id);
        return (
          <div className="task" key={task.id} {...shared("task", task.id)}>
            <i data-confirmed={asset.queue?.taskIds.includes(task.id)}>{i + 1}</i>
            <b>{taskName(action)}</b>
            <span>{gap !== undefined && distance(gap)}</span>
            {execution.cancelRequested
              ? <span className="end" data-tone="warn">Cancel requested</span>
              : <button className="text-button" disabled={!live} onClick={() => ask({ type: "cancel", taskId: task.id })}>Cancel</button>}
            {job && <Steps job={job} />}
          </div>
        );
      })}
    </section>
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
      <h3 {...shared("asset", asset.id, "History")}>History</h3>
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
  const fix = useMotion(m => m[asset.id]?.last);
  const following = useUi(u => u.follow === asset.id);
  const now = useNow();
  const state = doing(asset, tasks, fix);
  const lost = asset.contact.status === "no" && fix ? " for " + age(now - fix.time) : "";
  const item: Selected = { type: "asset", id: asset.id };
  return (
    <>
      <Head item={item} mark={<Mark item={item} sidc={assetSymbol(asset).sidc} />} name={asset.name}
        state={<span data-tone={state.tone} {...partOf(item, "state")}>{state.text + lost}</span>} kind={typeName[asset.description.type] + " " + asset.id}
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

function FeatureDetails({ id, view }: { id: string; view: MapView }) {
  const feature = usePicture(p => p.features.find(f => f.id === id));
  if (!feature) return null;
  const { geometry, label, note, attribution } = feature;
  const middle = middleOf(geometry);
  return (
    <>
      <Head item={{ type: "feature", id }} mark={<FeatureMark feature={feature} />} name={label} state={sizeOf(feature)} kind={shapeName[geometry.type] + " " + id}
        tools={<button className="icon-button" title="Center on map" onClick={() => view.look(middle)}><Crosshair /></button>} />
      <div className="scroll">
        <Facts rows={[
          ["Note", note],
          ["Outline", geometry.type === "Polygon" && distance(lengthOf(geometry.coordinates[0]))],
          ["Middle", geometry.type !== "Point" && place(middle)],
          ["Added", clock(Date.parse(attribution.createdAt))],
        ]} />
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
  if (type === "gateway") return <GatewayDetails id={id} />;
  if (type === "device") return <DeviceDetails id={id} />;
  if (type === "plugin") return <PluginDetails id={id} />;
  if (type === "source") return <SourceDetails id={id as SourceId} />;
  return null;
}

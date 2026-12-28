import { ChevronLeft, Crosshair, LocateFixed } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { desk, report, useAsset, useEvents, useMotion, useNow, usePicture, useTrails, type Asset, type Task } from "../core";
import { describe } from "../describe";
import { age, clock, degrees, distance, meters, place, speed } from "../format";
import { areaOf, lengthOf, metres, middleOf } from "../geo";
import { fixAt, type MapView } from "../map";
import { coneOf } from "../map/cone";
import { assetSymbol, sightingSymbol, symbolUrl } from "../map/symbols";
import { useHeights } from "../map/tiles";
import { useSeen } from "../seen";
import { battery, doing, taskName, typeName } from "../state";
import { idOf, sensorName, size, spotOf, titleOf } from "../sightings";
import { useTracks } from "../tracks";
import { menuOn, panelNames, useUi, type Selected } from "../ui";
import { appliedPause, ask, assetOf, jobsOf, timeOf, type Job } from "../work";
import { useNames } from "./activity";
import { FeatureMark, shapeName, sizeOf } from "./features";
import { ObservationTab } from "./observations";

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

function useGround(point?: { latitude: number; longitude: number }) {
  const key = point && [point.latitude.toFixed(4), point.longitude.toFixed(4)].join();
  const [height, setHeight] = useState<number>();
  useEffect(() => {
    if (!key) return;
    const [latitude, longitude] = key.split(",").map(Number);
    let current = true;
    desk.heightAt({ latitude, longitude }).then(h => { if (current) setHeight(h); }, () => {});
    return () => { current = false; };
  }, [key]);
  return height;
}

/** Land asks first, because the Asset comes down wherever it is. */
function Land({ asset, close }: { asset: Asset; close(): void }) {
  const live = useOnline();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current!.focus(), []);
  return (
    <div className="commands" role="alertdialog" aria-label="Land" onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <p>Land {asset.name} right where it is?</p>
      <button ref={cancel} onClick={close}>Cancel</button>
      <button className="primary" disabled={!live} onClick={() => { close(); void ask({ type: "command", assetId: asset.id, action: { command: "land" } }); }}>Land</button>
    </div>
  );
}

function Commands({ asset }: { asset: Asset }) {
  const live = useOnline();
  const picking = useUi(u => u.picking);
  const [landing, setLanding] = useState(false);
  const { commands, settings } = asset.description;
  const paused = appliedPause(asset);
  const wanted = asset.requestedSettings.pause ?? paused;
  const waiting = wanted !== paused;
  const ready = (command: typeof commands[number]) => (asset.availability as string[]).includes(command);
  if (!commands.length && !settings.length) return null;
  if (landing) return <Land asset={asset} close={() => setLanding(false)} />;
  return (
    <div className="commands">
      {commands.map(command => (
        <button key={command} disabled={!live} data-off={!ready(command)} aria-pressed={command === "move-to" && picking === asset.id}
          title={ready(command) ? undefined : asset.name + " says it cannot do this right now"}
          onClick={() => {
            if (command === "move-to") useUi.setState({ picking: picking ? undefined : asset.id, draft: undefined });
            else if (command === "land") setLanding(true);
            else void ask({ type: "command", assetId: asset.id, action: { command } });
          }}>
          {{ "move-to": picking ? "Pick a point" : "Move", takeoff: "Take off", "return-home": "Return home", land: "Land" }[command]}
        </button>
      ))}
      {settings.includes("pause") && (
        <button disabled={!live} aria-pressed={wanted} data-waiting={waiting}
          onClick={() => ask({ type: "setting", assetId: asset.id, setting: { setting: "pause", value: !wanted } })}>
          {waiting ? "Awaiting Asset" : paused ? "Resume" : "Pause"}
        </button>
      )}
    </div>
  );
}

function Readings({ asset, view }: { asset: Asset; view: MapView }) {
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
        <thead><tr><th /><th>Now</th><th><button onClick={() => past && view.look(past)}>{clock(at)}</button></th></tr></thead>
      )}
      <tbody>
        {rows.map(([key, value, before, old, tone]) => (
          <tr key={key}>
            <th scope="row">{key}</th>
            <td data-tone={tone}>{value || "Not reported"}</td>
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

function Queue({ asset, jobs }: { asset: Asset; jobs: Job[] }) {
  const tasks = usePicture(p => p.tasks);
  const live = useOnline();
  const fix = useMotion(m => m[asset.id]?.last);
  const queue = asset.wantedQueue.map(id => tasks.find(t => t.id === id)).filter(t => t !== undefined);
  const cancelling = tasks.filter(t => t.assetId === asset.id && t.execution.cancelRequested && !asset.wantedQueue.includes(t.id));
  let from = fix;
  return (
    <section>
      <h3>Queue</h3>
      {!queue.length && !cancelling.length && <p className="quiet-line">Empty</p>}
      {[...queue, ...cancelling].map((task, i) => {
        const { action, execution } = task;
        const target = action.command === "move-to" ? action.position : undefined;
        const gap = from && target ? metres(from, target) : undefined;
        if (target && from) from = { ...from, ...target };
        const job = jobs.find(j => j.id === task.id);
        return (
          <div className="task" key={task.id}>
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

function History({ asset }: { asset: Asset }) {
  const events = useEvents();
  const at = useUi(u => u.at);
  const lines = useMemo(() => events
    .filter(e => assetOf(e) === asset.id)
    .map((event, index) => ({ index, time: timeOf(event), line: (event.type === "registered" ? { text: "Registered" } : describe(event, () => "")) as { text: string; tone?: "bad" | "warn" } }))
    .filter(({ line }) => line)
    .reverse().slice(0, 200), [events, asset.id]);
  return (
    <section className="history">
      <h3>History</h3>
      {lines.map(({ index, time, line }) => {
        const text = line.text.trim().replace(/^\. /, "").replace(/ (to|for)  by/, " by").replace(/ (to|for) +by/, " by");
        return (
          <button className="row event-row" key={index} aria-pressed={at === time} onClick={() => useUi.setState({ at: time })}>
            <time>{clock(time)}</time>
            <span data-tone={line.tone}>{text[0].toUpperCase() + text.slice(1)}</span>
          </button>
        );
      })}
    </section>
  );
}

function AssetDetails({ asset, view }: { asset: Asset; view: MapView }) {
  const events = useEvents();
  const jobs = useMemo(() => jobsOf(events, asset.id), [events, asset.id]);
  const tasks = usePicture(p => p.tasks);
  const fix = useMotion(m => m[asset.id]?.last);
  const following = useUi(u => u.follow === asset.id);
  const now = useNow();
  const state = doing(asset, tasks, fix);
  const lost = asset.contact.status === "no" && fix ? " for " + age(now - fix.time) : "";
  return (
    <>
      <Head mark={<img src={symbolUrl(assetSymbol(asset).sidc)} alt="" />} name={asset.name}
        state={<span data-tone={state.tone}>{state.text + lost}</span>} kind={typeName[asset.description.type] + " " + asset.id}
        tools={<>
          <button className="icon-button" title="Center on map" onClick={() => fix && view.look(fix)}><Crosshair /></button>
          <button className="icon-button" title="Follow" aria-pressed={following}
            onClick={() => useUi.setState({ follow: following ? undefined : asset.id })}><LocateFixed /></button>
        </>} />
      <Commands asset={asset} />
      <div className="scroll">
        <Readings asset={asset} view={view} />
        {asset.description.commands.length > 0 && <Queue asset={asset} jobs={jobs} />}
        <History asset={asset} />
      </div>
    </>
  );
}

function SightingDetails({ id, view }: { id: string; view: MapView }) {
  const latest = usePicture(p => p.sightings.find(s => idOf(s) === id));
  const sighting = useSeen(seen => seen.find(s => idOf(s) === id)) ?? latest;
  useHeights(); // A cone needs the ground under it.
  const cone = sighting && coneOf(sighting);
  const source = useAsset(sighting?.measurement.sourceId);
  const names = useNames();
  const now = useNow();
  const [count, setCount] = useState<{ count: number; first: number }>();
  const observedAt = sighting?.measurement.observedAt;
  useEffect(() => {
    const [sourceId, thread] = id.split(".");
    desk.sightings(sourceId, Number(thread)).then(all => setCount({ count: all.length, first: Date.parse(all[0].measurement.observedAt) }), () => {});
  }, [id, observedAt]);
  if (!sighting) return null;
  const { sourceId, classification, location, confidence, sensor, velocity, note } = sighting.measurement;
  const spot = spotOf(location);
  const altitude = location.form === "point" ? location.position.altitude : location.form === "area" ? location.altitude : undefined;
  const margin = "altitudeError" in location.uncertainty && location.uncertainty.altitudeError;
  const rows: [string, ReactNode][] = [
    ["Seen by", source && <button className="text-button" onClick={() => useUi.getState().select({ type: "asset", id: source.id })}>{source.name}</button> || names(sourceId)],
    ["Sensor", sensorName[sensor]],
    ["Confidence", confidence !== undefined && Math.round(confidence * 100) + "%"],
    ["Bearing", "bearing" in location && `${degrees(location.bearing)} ± ${location.uncertainty.bearingError}°`],
    ["Elevation", cone && `${Math.abs(cone.tilt)}° ${cone.tilt < 0 ? "down" : "up"} ± ${"bearingError" in location.uncertainty && location.uncertainty.bearingError}°`],
    ["Meets ground", cone && cone.landing.length > 0 && distance(cone.reach) + " away"],
    ["Ground area", cone && cone.landing.length > 0 && size(areaOf([cone.landing]))],
    ["Reach", !cone && location.form === "bearing" && "Up to " + distance(location.maxRange)],
    ["Distance", "distance" in location && `${distance(location.distance)} ± ${location.uncertainty.distanceError} m`],
    ["Area", location.form === "area" && size(areaOf(location.geometry.coordinates))],
    ["Edge", location.form === "area" && `± ${location.uncertainty.boundaryError} m`],
    ["Position", spot && place(spot.position)],
    ["Accuracy", spot && `± ${spot.error} m`],
    ["Altitude", altitude !== undefined && meters(altitude) + (margin ? ` ± ${margin} m` : "")],
    ["Speed", velocity && speed(Math.hypot(velocity.east, velocity.north))],
    ["Heading", velocity && degrees((Math.atan2(velocity.east, velocity.north) * 180) / Math.PI + 360)],
    ["Climb", velocity?.up !== undefined && speed(velocity.up)],
    ["First seen", count && clock(count.first)],
    ["Last seen", clock(Date.parse(observedAt!)) + ", " + age(now - Date.parse(observedAt!)) + " ago"],
    ["Reports", count?.count],
    ["Note", note !== titleOf(sighting) && note],
  ];
  return (
    <>
      <Head mark={<img src={symbolUrl(sightingSymbol(sighting).sidc)} alt="" />} name={titleOf(sighting)}
        state={<span className="cap">{classification.affiliation ?? "unknown"}</span>} kind={"Observation " + id}
        tools={<button className="icon-button" title="Center on map" onClick={() => view.lookAt(sighting)}><Crosshair /></button>} />
      <div className="scroll"><Facts rows={rows} /></div>
    </>
  );
}

function TrackDetails({ id, view }: { id: string; view: MapView }) {
  const track = useTracks().find(t => t.id === id);
  const now = useNow();
  if (!track) return null;
  return (
    <>
      <Head mark={<img src={symbolUrl(sightingSymbol(track.from[0]).sidc)} alt="" />} name={track.kind}
        state={<span className="cap">{track.from[0].measurement.classification.affiliation ?? "unknown"}</span>} kind={track.name}
        tools={<button className="icon-button" title="Center on map" onClick={() => view.look(track.position, 700, Math.max(view.map.getZoom(), track.from.length > 1 ? 16.5 : 14.5))}><Crosshair /></button>} />
      <div className="scroll">
        <Facts rows={[
          ["Position", place(track.position)],
          ["Accuracy", `± ${track.accuracy} m`],
          ["Speed", track.speed !== undefined && speed(track.speed)],
          ["Estimated", clock(track.time) + ", " + age(now - track.time) + " ago"],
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
      <Head mark={<FeatureMark feature={feature} />} name={label} state={sizeOf(feature)} kind={shapeName[geometry.type] + " " + id}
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

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <table className="readings"><tbody>
      {rows.filter(([, value]) => value).map(([key, value]) => <tr key={key}><th scope="row">{key}</th><td colSpan={2}>{value}</td></tr>)}
    </tbody></table>
  );
}

function Head({ mark, name, state, kind, tools }: { mark: ReactNode; name: string; state: ReactNode; kind: string; tools?: ReactNode }) {
  const panel = useUi(menuOn);
  return (
    <>
      <header className="panel-head">
        <button className="back" onClick={() => useUi.setState({ panel, open: false })}><ChevronLeft />{panel && panelNames[panel]}</button>
        {tools}
      </header>
      <div className="detail-head">
        {mark}
        <div>
          <h2 className="cap">{name}</h2>
          <p>{typeof state === "string" ? <span>{state}</span> : state}<span>{kind}</span></p>
        </div>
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
  return null;
}

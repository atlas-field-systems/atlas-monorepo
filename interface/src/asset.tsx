// One Asset on the whole screen. The map beside it follows it.
import { useEffect, useMemo } from "react";
import { report, useAsset, useCurrentFix, useEvents, useMotion, usePicture, useTrails, type Asset } from "./core";
import { clock, degrees, distance, meters, speed } from "./format";
import { metres } from "./geo";
import { inLanes, Lanes } from "./lanes";
import { fixAt, type MapView } from "./map";
import { assetSymbol } from "./map/symbols";
import { shared } from "./moves";
import { Commands, History, Readings } from "./panels/details";
import { Facts, Mark, partOf } from "./panels/list";
import { Queue } from "./panels/queue";
import { doing, typeName } from "./state";
import { useUi, type Selected } from "./ui";
import { assetOf, timeOf } from "./work";

const around = (bearing: number, away: number): [number, number] => [Math.sin((bearing * Math.PI) / 180) * away, -Math.cos((bearing * Math.PI) / 180) * away];

/** Which way it moves and which way its camera looks, seen from above with north up. */
function Compass({ asset }: { asset: Asset }) {
  const at = useUi(u => u.at);
  const heading = useMotion(m => m[asset.id]?.last.heading);
  const trail = useTrails(t => t[asset.id]);
  const then = at !== undefined && trail?.length ? fixAt(trail, at).heading : undefined;
  const camera = report(asset, "camera");
  if (heading === undefined && !camera) return null;
  const arrow = (bearing: number) => `M${[around(bearing, 33), around(bearing + 145, 17), around(bearing + 180, 8), around(bearing - 145, 17)].join("L")}Z`;
  const half = camera && Math.min(359, camera.horizontalFov) / 2;
  return (
    <div className="compass">
      <svg viewBox="-46 -58 92 104" aria-hidden="true">
        {camera && <path className="view-cone" d={`M0,0L${around(camera.orientation.bearing - half!, 44)}A44,44 0 ${half! > 90 ? 1 : 0} 1 ${around(camera.orientation.bearing + half!, 44)}Z`} />}
        <circle r={44} />
        {Array.from({ length: 24 }, (_, i) => i * 15).map(b => <path key={b} d={`M${around(b, 44)}L${around(b, b % 90 ? 41 : 37)}`} />)}
        <text y={-48}>N</text>
        {then !== undefined && <path className="heading-then" d={arrow(then)} />}
        {heading !== undefined && <path className="heading-now" d={arrow(heading)} />}
      </svg>
      <dl>
        {heading !== undefined && <><dt {...shared("asset", asset.id, "Heading/label")}>Heading</dt><dd {...shared("asset", asset.id, "Heading")}>{degrees(heading)}</dd></>}
        {camera && <>
          <dt {...shared("asset", asset.id, "Camera/label")}>Camera</dt>
          <dd {...shared("asset", asset.id, "Camera")}>{degrees(camera.orientation.bearing)}, {Math.abs(camera.orientation.elevation)}° {camera.orientation.elevation < 0 ? "down" : "up"}</dd>
          <dt>Field of view</dt><dd>{camera.horizontalFov}° × {camera.verticalFov}°</dd>
        </>}
      </dl>
    </div>
  );
}

function SoFar({ asset }: { asset: Asset }) {
  const trail = useTrails(t => t[asset.id]);
  const records = usePicture(p => p.tasks);
  const moved = useMemo(() => {
    if (!trail?.length || asset.description.type === "sensor") return;
    let far = 0, fast: number | undefined, high: number | undefined;
    for (const [i, fix] of trail.entries()) {
      if (i > 0) far += metres(trail[i - 1], fix);
      if (fix.speed !== undefined) fast = Math.max(fast ?? -Infinity, fix.speed);
      if (fix.altitude !== undefined) high = Math.max(high ?? -Infinity, fix.altitude);
    }
    return { far, fast, high };
  }, [trail, asset.description.type]);
  const ended = (end: "done" | "failed" | "cancelled") => {
    const count = records.filter(task => task.assetId === asset.id && task.execution.state === end).length;
    return count > 0 && `${count} ${end === "done" ? "finished" : end}`;
  };
  const tasks = [ended("done"), ended("failed"), ended("cancelled")].filter(Boolean).join(", ");
  if (!moved && !tasks) return null;
  return (
    <section>
      <h3>This Run</h3>
      <Facts rows={[["Travelled", moved && distance(moved.far)], ["Top speed", moved && speed(moved.fast)], ["Highest", moved?.high !== undefined && meters(moved.high)], ["Tasks", tasks || asset.description.commands.length > 0 && "None finished"]]} />
    </section>
  );
}

const reportName = { position: "position", battery: "battery", camera: "camera", observation: "Observations", setting: "" } as const;
function About({ asset }: { asset: Asset }) {
  const events = useEvents();
  const { description: { reports, limits } } = asset;
  const registered = events.find(e => e.type === "registered" && assetOf(e) === asset.id);
  const { sidc, affiliation } = assetSymbol(asset);
  const sends = reports.map(r => reportName[r]).filter(Boolean).join(", ");
  return (
    <section>
      <h3>About</h3>
      <Facts rows={[
        ["Registered", registered && clock(timeOf(registered))],
        ["Reports", <span className="cap">{sends}</span>],
        ["Ceiling", limits.maxAltitude !== undefined && meters(limits.maxAltitude)],
        ["Side", <span className="cap">{affiliation}</span>],
        ["Symbol", sidc],
      ]} />
    </section>
  );
}

export function AssetScreen({ view }: { view: MapView }) {
  const id = useUi(u => u.selected?.id);
  const asset = useAsset(id);
  const events = useEvents();
  const tasks = usePicture(p => p.tasks);
  const fix = useCurrentFix(id);
  // An Asset lives as long as its Run.
  useEffect(() => { if (!asset) queueMicrotask(() => useUi.getState().go("home")); }, [!asset]); // React changes the page after this.
  if (!asset) return null;
  const state = doing(asset, tasks, fix, events);
  const works = asset.description.commands.length > 0;
  const item: Selected = { type: "asset", id: asset.id };
  return (
    <div className="asset-screen" key={asset.id}>
      <section className="asset-info">
        <div className="detail-head">
          <Mark item={item} sidc={assetSymbol(asset).sidc} />
          <div>
            <h2 className="cap" {...partOf(item, "name")}>{asset.name}</h2>
            <p><span data-tone={state.tone} {...partOf(item, "state")}>{state.text}</span><span {...partOf(item, "kind")}>{typeName[asset.description.type]} {asset.id}</span></p>
          </div>
        </div>
        <Commands asset={asset} />
        <div className="asset-body" data-works={works}>
          <div className="scroll">
            <Compass asset={asset} />
            <Readings asset={asset} view={view} without={[...inLanes(asset), "Heading", "Camera"]} />
            <SoFar asset={asset} />
            <About asset={asset} />
          </div>
          <Lanes asset={asset} />
        </div>
      </section>
      <div className="asset-map hole" />
      <section className="asset-side" data-works={works}>
        {works && <div className="scroll"><Queue asset={asset} /></div>}
        <div className="scroll"><History asset={asset} /></div>
      </section>
    </div>
  );
}

// What the System page shows in the map's place. Core in the middle and everything connected to it, wired up.
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { desk, report, useCurrentFix, useNow, useEvents, usePicture, type Asset, type Gateway } from "./core";
import { age, minute, reportAge, speed, whole } from "./format";
import { assetSymbol } from "./map/symbols";
import { shared } from "./moves";
import { Mark, partOf, type Info } from "./panels/list";
import { marks, Meter } from "./panels/system";
import { battery, doing } from "./state";
import { sourceName, supplies, useSystem, useSystemFeed, type SourceId } from "./system";
import { useUi, type Selected } from "./ui";

const since = (now: number, heard?: string | null): Info => ({ text: heard ? age(now - Date.parse(heard)) : undefined });
function Node({ item, mark, name, fresh, info, end, onLook }: {
  item: Selected; mark: ReactNode; name: string; fresh?: Info; info: (Info | undefined | false)[]; end?: Info; onLook(id?: string): void;
}) {
  const selected = useUi(u => u.open && u.selected?.type === item.type && u.selected.id === item.id);
  const of = (part?: string) => item.type === "asset" ? partOf(item, part) : {}; // Other screens show an Asset in other shapes, so its parts move on their own.
  return (
    <button className="node" data-node={item.id} {...partOf(item, "box")} aria-pressed={selected} onClick={e => { e.stopPropagation(); useUi.getState().select(item); }}
      onPointerEnter={() => onLook(item.id)} onPointerLeave={() => onLook()}>
      {mark}
      <span><b {...of("name")}>{name}</b><span className="end" data-tone={fresh?.tone} {...of("age")}>{fresh?.text}</span></span>
      <span className="node-info">
        {info.map(part => part && part.text && <span key={part.text} className="cap" data-tone={part.tone} {...of(part.part)}>{part.text}</span>)}
        {end?.text && <span className="end" data-tone={end.tone} {...of(end.part)}>{end.text}</span>}
      </span>
    </button>
  );
}

type Wire = { from: string; to: string; lost?: boolean; /** Which of Core's inputs it uses, from the top. */ input?: number };
const inputs = 3;
const crisp = (at: number) => Math.round(at) + 0.5; // A one pixel line stays one pixel.
/** Lines that leave a node, run along a shared upright and arrive at the other end. */
function Wires({ wires, lit }: { wires: Wire[]; lit?: string }) {
  const svg = useRef<SVGSVGElement>(null);
  const [paths, setPaths] = useState<Record<string, string>>({});
  const key = wires.map(w => w.from + ">" + w.to).join();
  useLayoutEffect(() => {
    const board = svg.current!.parentElement!;
    function measure() {
      const origin = svg.current!.getBoundingClientRect();
      const box = (id: string) => board.querySelector(`[data-node="${id}"]`)!.getBoundingClientRect();
      setPaths(Object.fromEntries(wires.map(({ from, to, input }) => {
        const a = box(from), b = box(to);
        const [x1, x2] = [a.right - origin.left, b.left - origin.left];
        const y1 = crisp(a.top + a.height / 2 - origin.top);
        const y2 = crisp(b.top + b.height * (input === undefined ? 0.5 : (input + 1) / (inputs + 1)) - origin.top);
        const turn = crisp(x1 + (x2 - x1) * (input === 1 ? 0.4 : 0.6));
        return [from + ">" + to, `M${x1} ${y1}H${turn}V${y2}H${x2}`];
      })));
    }
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(board);
    return () => sizes.disconnect();
  }, [key]);
  // An Asset's line goes on through its Gateway to Core.
  const through = wires.find(w => w.to === lit)?.from;
  const isLit = (w: Wire) => lit !== undefined && (w.from === lit || w.to === lit || w.to === through && w.from === "core");
  const order = (w: Wire) => (isLit(w) ? 2 : 0) + (w.lost ? 0 : 1); // Where lines share a stretch, lit goes on top and a working one covers a lost one.
  return (
    <svg className="wires" ref={svg} aria-hidden="true">
      {[...wires].sort((a, b) => order(a) - order(b)).map(wire => <path key={wire.from + ">" + wire.to} d={paths[wire.from + ">" + wire.to]} data-lost={wire.lost} data-lit={isLit(wire)} />)}
    </svg>
  );
}

function CoreNode() {
  const service = useSystem(s => s.service);
  const live = usePicture(p => p.status === "live");
  const gigabytes = (bytes: number) => whole(bytes / 1e9);
  const full = service?.health === "storageFull";
  return (
    <button className="node hub" data-node="core" {...shared("core")} onClick={() => { const { screen, go, select } = useUi.getState(); if (screen === "system") select(); else go("system"); }}>
      <span><b>Core</b><span className="end" data-tone={!live || full ? "bad" : undefined}>{!live ? "Lost" : full ? "Disk full" : "Healthy"}</span></span>
      {service && <>
        <span title="Over the last five seconds">Load<b>{Math.round(service.load * 100)}%</b></span>
        <Meter part={service.load} tone={service.load > 0.8 ? "warn" : undefined} />
        <span>Disk<b>{gigabytes(service.usedBytes)} of {gigabytes(service.totalBytes)} GB</b></span>
        <Meter part={service.usedBytes / service.totalBytes} tone={full ? "bad" : undefined} />
        <span>Running since<b>{minute(service.startedAt)}</b></span>
      </>}
    </button>
  );
}

function AssetNode({ asset, onLook }: { asset: Asset; onLook(id?: string): void }) {
  const now = useNow();
  const events = useEvents();
  const tasks = usePicture(p => p.tasks);
  const fix = useCurrentFix(asset.id);
  const position = report(asset, "position");
  const reached = asset.contact.status === "yes";
  const item: Selected = { type: "asset", id: asset.id };
  return <Node item={item} mark={<Mark item={item} sidc={assetSymbol(asset).sidc} />} name={asset.name} onLook={onLook}
    fresh={{ text: position && reportAge(now, position.measuredAt) }} info={[{ ...doing(asset, tasks, fix, events), part: "state" }, reached && fix?.speed !== undefined && fix.speed > 0.3 && { text: speed(fix.speed), part: "Speed" }]} end={{ ...battery(asset), part: "Battery" }} />;
}

function GatewayNode({ gateway, own, onLook }: { gateway: Gateway; own: Asset[]; onLook(id?: string): void }) {
  const now = useNow();
  const { status, lastContactAt } = gateway.contact;
  const lost = status !== "yes";
  const reached = own.filter(a => a.contact.status === "yes").length;
  return <Node item={{ type: "gateway", id: gateway.id }} mark={marks.gateway} name={gateway.name} onLook={onLook}
    fresh={since(now, lastContactAt)}
    info={[lost ? { text: "Lost", tone: "bad" } : { text: gateway.health ?? "starting", tone: gateway.health === "unhealthy" ? "warn" : undefined },
      reached < own.length ? { text: `${reached} of ${own.length} Assets`, tone: "warn" } : { text: own.length === 1 ? "1 Asset" : own.length + " Assets" }]}
    end={{ text: "fieldlink" in gateway ? gateway.fieldlink.type.toUpperCase() : undefined }} />;
}

/** Covers the map while the System page is open. */
export function Diagram({ shown }: { shown: boolean }) {
  const [kept, keep] = useState(shown); // What it shows stays while it fades out.
  if (shown && !kept) keep(true);
  useSystemFeed(shown);
  return (
    <div className="diagram" data-shown={shown} inert={!shown} onClick={() => useUi.getState().select()} onTransitionEnd={() => { if (!shown) keep(false); }}>
      {kept && <Board />}
    </div>
  );
}

/** The whole diagram, or only Core and its Gateways for the home screen. */
export function Board({ brief }: { brief?: boolean }) {
  const { assets, controls, sightings, area, ...picture } = usePicture();
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const gateways = picture.gateways.toSorted(byName), plugins = picture.plugins.toSorted(byName);
  const { devices, sources } = useSystem();
  const now = useNow();
  const [looked, setLooked] = useState<string>();
  const selected = useUi(u => u.open ? u.selected?.id : undefined);
  const here = desk.session.id;
  const connected = devices.filter(d => d.contact.status === "yes").sort((a, b) => Number(b.id === here) - Number(a.id === here) || byName(a, b));
  const branches = gateways.map(gateway => ({
    gateway, own: assets.filter(a => (gateway.assetIds as string[]).includes(a.id)).sort(byName),
  }));
  const wires = useMemo<Wire[]>(() => brief ? gateways.map(g => ({ from: "core", to: g.id, lost: g.contact.status !== "yes" })) : [
    ...connected.map(d => ({ from: d.id, to: "core", input: 0 })),
    ...plugins.map(p => ({ from: p.id, to: "core", input: 1, lost: p.contact.status !== "yes" })),
    ...(sources ? Object.keys(sources) : []).map(id => ({ from: id, to: "core", input: 2 })),
    ...branches.flatMap(({ gateway, own }) => [
      { from: "core", to: gateway.id, lost: gateway.contact.status !== "yes" },
      ...own.map(a => ({ from: gateway.id, to: a.id, lost: a.contact.status === "no" })),
    ]),
  ], [devices, picture.plugins, sources, picture.gateways, assets]);
  return (
    <div className="board" data-brief={brief}>
      <Wires wires={wires} lit={looked ?? (brief ? undefined : selected)} />
      {!brief && <div className="inputs">
        <section>
          <h3>Devices</h3>
          {connected.map(device => <Node key={device.id} item={{ type: "device", id: device.id }} mark={marks.device} name={device.name} onLook={setLooked}
            info={[{ text: device.username ?? device.role }]} end={{ text: device.id === here ? "This browser" : undefined }} />)}
        </section>
        <section>
          <h3>Plugins</h3>
          {plugins.map(plugin => {
            const { status, lastContactAt } = plugin.contact;
            const seen = sightings.filter(s => s.measurement.sourceId === plugin.id).length;
            return <Node key={plugin.id} item={{ type: "plugin", id: plugin.id }} mark={marks.plugin} name={plugin.name} onLook={setLooked}
              fresh={since(now, lastContactAt)}
              info={[status === "yes" ? { text: seen === 1 ? "1 Observation" : seen + " Observations" } : { text: "Lost", tone: "bad" }]}
              end={{ text: controls.find(c => c.pluginId === plugin.id)?.mayCommandAssets ? "May command" : undefined }} />;
          })}
        </section>
        <section>
          <h3>Map sources</h3>
          {sources && (["tiles", "terrain"] as SourceId[]).map(id => <Node key={id} item={{ type: "source", id }} mark={marks[id]} name={sourceName[sources[id].provider]} info={[{ text: supplies[id] }]}
            fresh={area && { text: area.status === "ready" ? "Area saved" : area.percent + "% saved", tone: area.status === "failed" ? "bad" : undefined }} onLook={setLooked} />)}
        </section>
      </div>}
      <CoreNode />
      <div className="branches">
        {branches.map(({ gateway, own }, i) => [
          <div className="titled" key={gateway.id}>{!i && <h3 {...shared("title/Gateways")}>Gateways</h3>}<GatewayNode gateway={gateway} own={own} onLook={setLooked} /></div>,
          !brief && <div className="titled" key={gateway.id + "/assets"}>{!i && <h3 {...shared("title/Assets")}>Assets</h3>}{own.map(asset => <AssetNode key={asset.id} asset={asset} onLook={setLooked} />)}</div>,
        ])}
      </div>
    </div>
  );
}

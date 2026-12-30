// The System page's side of the sidebar. The Run, the offline area and recent changes, then one connected thing at a time.
import { Monitor, Mountain, Plug, RadioTower, Route } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { desk, useEvents, useNow, usePicture, type Asset, type Event, type Gateway } from "../core";
import { describe } from "../describe";
import { age, clock, distance } from "../format";
import { metres } from "../geo";
import type { MapView } from "../map";
import { assetSymbol, symbolUrl } from "../map/symbols";
import { taskName } from "../state";
import { changesTo, concerns, isChange, sourceName, supplies, useSystem, type SourceId } from "../system";
import { idOf } from "../sightings";
import { useUi } from "../ui";
import { ask, send, timeOf } from "../work";
import { useNames, useTaskNames } from "./activity";
import { Facts, Head } from "./list";
import { ObservationTab } from "./observations";

const useLive = () => usePicture(p => p.status === "live");
export const marks = { gateway: <RadioTower />, device: <Monitor />, plugin: <Plug />, tiles: <Route />, terrain: <Mountain /> };

/** What happened, newest first. */
function Log({ about }: { about: (event: Event) => boolean }) {
  const events = useEvents();
  const names = useNames(), taskOf = useTaskNames();
  const lines = useMemo(() => events.filter(about).map(event => ({ time: timeOf(event), line: describe(event, names, taskOf) }))
    .filter(({ line }) => line).sort((a, b) => a.time - b.time).reverse().slice(0, 200), [events, names, taskOf, about]);
  return (
    <section className="history">
      <h3>History</h3>
      {lines.map(({ time, line }, i) => <p className="log" key={lines.length - i}><time>{clock(time)}</time><span data-tone={line!.tone}>{line!.text}</span></p>)}
    </section>
  );
}
const useLog = (id: string) => useMemo(() => (event: Event) => concerns(event, id), [id]);

/** Asks before something that cannot be taken back, in the place of the button that was pressed. */
function Sure({ question, note, act, cancel }: { question: string; note?: string; act: [string, () => void]; cancel: () => void }) {
  const live = useLive();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current!.focus(), []);
  return (
    <div className="commands" role="alertdialog" aria-label={question} onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } }}>
      <p>{question}</p>
      <button ref={button} onClick={cancel}>Cancel</button>
      <button className="primary" disabled={!live} onClick={() => { cancel(); act[1](); }}>{act[0]}</button>
      {note && <p className="note">{note}</p>}
    </div>
  );
}

function Run() {
  const { run, assets, tasks } = usePicture();
  const live = useLive();
  const [warning, setWarning] = useState<string>();
  const open = tasks.filter(t => ["pending", "queued", "running"].includes(t.execution.state));
  const waiting = open.filter(t => !t.execution.cancelRequested);
  async function review() {
    const reply = await ask({ type: "inspectRun" });
    if (reply && "inspection" in reply) setWarning(reply.inspection.warning);
  }
  return (
    <section>
      <h3>Run</h3>
      <Facts rows={[["Started", clock(Date.parse(run))], ["Unfinished", !open.length && "No Tasks"]]} />
      {open.map(task => {
        const asset = assets.find(a => a.id === task.assetId)!;
        const stale = asset.staleWork?.taskIds.includes(task.id);
        return (
          <div className="row work-row" key={task.id}>
            <img src={symbolUrl(assetSymbol(asset).sidc)} alt="" />
            <button className="text-button" onClick={() => useUi.getState().select({ type: "asset", id: asset.id })}>{asset.name}</button>
            <span data-tone={stale ? "warn" : undefined}>{taskName(task.action)} {task.id}, {task.execution.state}{stale && " · Stale"}</span>
            {task.execution.cancelRequested ? <span data-tone="warn">Cancelling</span>
              : <button className="text-button" disabled={!live} onClick={() => ask({ type: "cancel", taskId: task.id })}>Cancel</button>}
          </div>
        );
      })}
      {warning
        ? <Sure question="End this Run for everyone?" note={[open.length === 1 ? "1 Task is unfinished." : open.length > 1 && open.length + " Tasks are unfinished.", warning].filter(Boolean).join(" ")}
          act={["End Run", () => void ask({ type: "endRun", run })]} cancel={() => setWarning(undefined)} />
        : <div className="commands">
          {waiting.length > 1 && <button disabled={!live} onClick={() => waiting.forEach(task => void ask({ type: "cancel", taskId: task.id }))}>Cancel all Tasks</button>}
          <button disabled={!live} onClick={review}>End Run</button>
        </div>}
    </section>
  );
}

type Outline = NonNullable<ReturnType<typeof useUi.getState>["box"]>;
/** How far it is across and from top to bottom. */
function sides({ west, east, south, north }: Outline) {
  const latitude = (south + north) / 2;
  return `${distance(metres({ latitude, longitude: west }, { latitude, longitude: east }))} × ${distance(metres({ latitude: south, longitude: west }, { latitude: north, longitude: west }))}`;
}

function Offline({ view }: { view: MapView }) {
  const area = usePicture(p => p.area);
  const live = useLive();
  const { boxing, box } = useUi();
  const stop = () => useUi.setState({ boxing: false, box: undefined });
  const keep = async (outline: Outline) => { if ((await ask({ type: "selectArea", outline }))?.type === "accepted") stop(); };
  return (
    <section>
      <h3>Offline maps</h3>
      {area && !boxing && <>
        <Facts rows={[
          ["Area", sides(area.outline)],
          ["Status", area.status === "ready" ? "Ready without internet" : area.status === "failed" ? <span data-tone="bad">Stopped at {area.percent}%. Choose it again to go on.</span> : `Downloading, ${area.percent}%`],
        ]} />
        {area.status === "downloading" && <Meter part={area.percent / 100} />}
      </>}
      {boxing && <Facts rows={[["Area", box ? sides(box) : "Drag a box on the map"]]} />}
      <div className="commands">
        {boxing ? <>
          <button onClick={stop}>Cancel</button>
          <button className="primary" disabled={!live || !box} onClick={() => void keep(box!)}>Download</button>
        </> : <>
          {area && <button onClick={() => { useUi.setState({ layers: { ...useUi.getState().layers, offline: true } }); view.showArea(area.outline); }}>Show on map</button>}
          <button disabled={!live} onClick={() => useUi.setState({ boxing: true, follow: undefined })}>Choose area</button>
        </>}
      </div>
    </section>
  );
}
export const Meter = ({ part, tone }: { part: number; tone?: "bad" | "warn" }) => <div className="meter" data-tone={tone}><i style={{ width: part * 100 + "%" }} /></div>;

export function System({ view }: { view: MapView }) {
  const run = usePicture(p => p.run);
  return (
    <>
      <header className="panel-head"><h2>System</h2></header>
      <div className="scroll">
        <Run key={run} />
        <Offline view={view} />
        <Log about={isChange} />
      </div>
    </>
  );
}

type Managed = Extract<Gateway, { settings: unknown }>;
type Setting = Managed["settings"][string];
/** One setting the Gateway described itself. It shows the value the Gateway confirmed until another is typed. */
function SettingRow({ gateway, target, name, setting }: { gateway: Gateway; target: "gateway" | "fieldlink"; name: string; setting: Setting }) {
  const live = useLive() && gateway.contact.status === "yes";
  const events = useEvents();
  const [text, setText] = useState<string>();
  const { last, unused } = useMemo(() => {
    const changes = changesTo(events, gateway.id);
    const index = changes.findLastIndex(({ action }) => action.type === "edit" && action.target === target && action.setting === name);
    const last = changes.at(index);
    return index < 0 ? {} : { last, unused: last!.outcome.status === "succeeded" && !changes.slice(index).some(({ action, outcome }) => action.type === "restart" && outcome.status === "succeeded") };
  }, [events, gateway.id, target, name]);
  const waiting = last?.outcome.status === "relayed";
  const refused = last && "reason" in last.outcome && text !== undefined && last.action.type === "edit" && String(last.action.value) === text ? last.outcome.reason : undefined;
  const { value, unit, description, requiresRestart } = setting;
  useEffect(() => { if (last?.outcome.status === "succeeded") setText(undefined); }, [last]);
  const save = (value: string | number | boolean) => void ask({ type: "manageGateway", gatewayId: gateway.id, action: { type: "edit", target, setting: name, value } });
  const valid = typeof value !== "number" || Number.isFinite(Number(text));
  const changed = text !== undefined && text.trim() !== "" && text !== String(value);
  return (
    <form className="setting" onSubmit={e => { e.preventDefault(); if (changed && valid) save(typeof value === "number" ? Number(text) : text); }}>
      <label htmlFor={target + name}>{description}</label>
      {typeof value === "boolean"
        ? <input id={target + name} type="checkbox" checked={value} disabled={!live || waiting} onChange={e => save(e.target.checked)} />
        : <span><input id={target + name} inputMode={typeof value === "number" ? "numeric" : undefined} data-number={typeof value === "number"} value={text ?? String(value)} disabled={!live || waiting}
          onChange={e => setText(typeof value === "number" ? e.target.value.replace(/[^\d.-]/g, "") : e.target.value)}
          onKeyDown={e => { if (e.key === "Escape" && text !== undefined) { e.stopPropagation(); setText(undefined); } }} /> {unit}</span>}
      {waiting ? <p data-tone="warn">Awaiting {gateway.name}</p> : refused ? <p data-tone="bad">{refused}</p>
        : changed ? <p>{requiresRestart && <span>Used after a restart</span>}<button className="text-button" disabled={!valid}>Save</button></p>
          : requiresRestart && unused && <p data-tone="warn">Used after a restart</p>}
    </form>
  );
}

function AssetRow({ asset }: { asset: Asset }) {
  const lost = asset.contact.status === "no";
  return (
    <button className="row link-row" onClick={() => useUi.getState().select({ type: "asset", id: asset.id })}>
      <img src={symbolUrl(assetSymbol(asset).sidc)} alt="" /><b>{asset.name}</b>
      <span className="end" data-tone={lost ? "bad" : undefined}>{lost ? "No contact" : "In contact"}</span>
    </button>
  );
}

export function GatewayDetails({ id }: { id: string }) {
  const gateway = usePicture(p => p.gateways.find(g => g.id === id));
  const assets = usePicture(p => p.assets);
  const events = useEvents();
  const now = useNow();
  const live = useLive();
  const about = useLog(id);
  const [asking, setAsking] = useState<"gateway" | "fieldlink">();
  const restarting = useMemo(() => changesTo(events, id).findLast(({ action, outcome }) => action.type === "restart" && outcome.status === "relayed"), [events, id]);
  if (!gateway) return null;
  const link = "fieldlink" in gateway ? gateway.fieldlink : undefined;
  const lost = gateway.contact.status !== "yes";
  const own = assets.filter(a => (gateway.assetIds as string[]).includes(a.id)).sort((a, b) => a.name.localeCompare(b.name));
  const reached = own.filter(a => a.contact.status === "yes").length;
  const managed = "settings" in gateway ? gateway as Managed : undefined;
  const settings = managed ? ([["gateway", managed.settings], ["fieldlink", managed.fieldlink.settings]] as const).flatMap(([target, all]) => Object.entries(all).map(([name, setting]) => ({ target, name, setting }))) : [];
  const restart = (target: "gateway" | "fieldlink") => void ask({ type: "manageGateway", gatewayId: gateway.id, action: { type: "restart", target } });
  return (
    <>
      <Head item={{ type: "gateway", id }} mark={marks.gateway} name={gateway.name} kind={"Gateway " + id}
        state={lost ? <span data-tone="bad">Lost</span> : restarting ? <span data-tone="warn">Restarting</span>
          : <span className="cap" data-tone={gateway.health === "unhealthy" ? "warn" : undefined}>{gateway.health ?? "Starting"}</span>} />
      {asking
        ? <Sure question={asking === "gateway" ? `Restart ${gateway.name}?` : `Restart the Fieldlink of ${gateway.name}?`} act={["Restart", () => restart(asking)]} cancel={() => setAsking(undefined)}
          note={reached > 0 ? `${reached === 1 ? "1 Asset loses" : reached + " Assets lose"} contact until it is back.` : undefined} />
        : <div className="commands">
          <button disabled={!live || lost || !!restarting} onClick={() => setAsking("gateway")}>Restart</button>
          <button disabled={!live || lost || !!restarting} onClick={() => setAsking("fieldlink")}>Restart Fieldlink</button>
        </div>}
      <div className="scroll">
        <Facts rows={[
          ["Last contact", gateway.contact.lastContactAt && age(now - Date.parse(gateway.contact.lastContactAt)) + " ago"],
          ["Fieldlink", link?.type.toUpperCase()],
          ...Object.values(link?.diagnostics ?? {}).map(({ description, value, unit }): [string, string] => [description, [value, unit].filter(part => part !== undefined).join(" ")]),
        ]} />
        {settings.length > 0 && <section><h3>Settings</h3>{settings.map(one => <SettingRow key={one.target + one.name} gateway={gateway} {...one} />)}</section>}
        <section><h3>Assets</h3>{own.map(asset => <AssetRow key={asset.id} asset={asset} />)}</section>
        <Log about={about} />
      </div>
    </>
  );
}

const roleName = { observer: "Observer", operator: "Operator", admin: "Admin" } as const;
export function DeviceDetails({ id }: { id: string }) {
  const device = useSystem(s => s.devices.find(d => d.id === id));
  const events = useEvents();
  const live = useLive();
  const about = useLog(id);
  if (!device) return null;
  const here = id === desk.session.id;
  const joined = events.findLast(e => e.type === "connected" && e.actor.id === id);
  const connected = device.contact.status === "yes";
  return (
    <>
      <Head item={{ type: "device", id }} mark={marks.device} name={device.name} state={connected ? "Connected" : "Disconnected"} kind={roleName[device.role]} />
      {!here && connected && <div className="commands"><button disabled={!live} onClick={() => ask({ type: "disconnectDevice", deviceId: id })}>Disconnect</button></div>}
      <div className="scroll">
        <Facts rows={[["User", device.username], ["Device", here && "This browser"], ["Connected", connected && joined && "Since " + clock(timeOf(joined))]]} />
        <Log about={about} />
      </div>
    </>
  );
}

export function PluginDetails({ id }: { id: string }) {
  const plugin = usePicture(p => p.plugins.find(one => one.id === id));
  const allowed = usePicture(p => p.controls.find(c => c.pluginId === id)?.mayCommandAssets ?? false);
  const sightings = usePicture(p => p.sightings);
  const live = useLive();
  const now = useNow();
  const about = useLog(id);
  if (!plugin) return null;
  const own = sightings.filter(s => s.measurement.sourceId === id);
  const { status, lastContactAt } = plugin.contact;
  return (
    <>
      <Head item={{ type: "plugin", id }} mark={marks.plugin} name={plugin.name} state={<span data-tone={status === "yes" ? undefined : "bad"}>{status === "yes" ? "Connected" : "Lost"}</span>} kind={"Plugin " + id} />
      <div className="scroll">
        <label className="row check-row bordered" title="Lets it send Tasks to Assets and cancel them">
          <span>May command Assets</span>
          <input type="checkbox" checked={allowed} disabled={!live} onChange={e => void ask({ type: "setPluginControl", pluginId: plugin.id, mayCommandAssets: e.target.checked })} />
        </label>
        <Facts rows={[
          ["Last contact", lastContactAt && age(now - Date.parse(lastContactAt)) + " ago"],
          ["Jobs", plugin.pluginJobTypes.map(({ label }) => label).join(", ") || "None"],
        ]} />
        {own.length > 0 && <section><h3>Observations</h3>{own.map(sighting => <ObservationTab key={idOf(sighting)} sighting={sighting} />)}</section>}
        <Log about={about} />
      </div>
    </>
  );
}

export function SourceDetails({ id }: { id: SourceId }) {
  const { sources, keys } = useSystem();
  const area = usePicture(p => p.area);
  if (!sources || !keys) return null;
  const { provider, credits, maxZoom } = sources[id];
  return (
    <>
      <Head item={{ type: "source", id }} mark={marks[id]} name={sourceName[provider]} state="Map source" kind={supplies[id]} />
      <div className="scroll">
        <Facts rows={[
          ["Finest level", "Zoom " + maxZoom],
          ["Key", keys[id].keySet ? "Set" : "Not needed"],
          ["Offline area", area ? area.status === "ready" ? "Saved" : area.percent + "% saved" : "None chosen"],
          ["Credit", credits.map(({ name, url }) => <a key={url} href={url} target="_blank" rel="noreferrer">{name}</a>)],
        ]} />
      </div>
    </>
  );
}

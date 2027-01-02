// The System page's side of the sidebar. The Run, the offline area and recent changes, then one connected thing at a time.
import { Monitor, Mountain, Plug, RadioTower, Route } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desk, hasRole, me, signOut, useActivity, useNow, useLive, useMay, usePicture, type Gateway } from "../core";
import { age, clock, distance, taskName } from "../format";
import { metres } from "../geo";
import type { MapView } from "../map";
import { assetSymbol, symbolUrl } from "../map/symbols";
import { changesTo, concerns, isChange, sourceName, supplies, useSystem, type Edit, type SourceId } from "../system";
import { idOf } from "../sightings";
import { useUi, type Outline } from "../ui";
import { ask, timeOf, unfinished } from "../work";
import { linesOf, useNames } from "./activity";
import { AssetTab } from "./assets";
import { Confirm, Facts, Head } from "./list";
import { ObservationTab } from "./observations";

export const marks = { gateway: <RadioTower />, device: <Monitor />, plugin: <Plug />, tiles: <Route />, terrain: <Mountain /> };

/** What happened, newest first. */
function Log({ id }: { id?: string }) {
  const { events } = useActivity();
  const names = useNames();
  const lines = useMemo(() => {
    const filtered = id ? events.filter(event => concerns(event, id)) : events.filter(isChange);
    return linesOf(filtered, names).slice(0, 200);
  }, [events, names, id]);
  return (
    <section className="history">
      <h3>History</h3>
      {lines.map(({ time, line }, i) => <p className="log" key={lines.length - i}><time>{clock(time)}</time><span data-tone={line.tone}>{line.text}</span></p>)}
    </section>
  );
}


/** Asks before something that cannot be taken back, in the place of the button that was pressed. */
function Sure({ question, note, act, cancel }: { question: string; note?: string; act: [string, () => void]; cancel: () => void }) {
  const may = useMay("admin");
  return (
    <Confirm label={question} question={question} cancel={cancel}>
      <button className="primary" disabled={!may} onClick={() => { cancel(); act[1](); }}>{act[0]}</button>
      {note && <p className="note">{note}</p>}
    </Confirm>
  );
}

function Run() {
  const { run, tasks } = usePicture();
  const may = useMay("operator"), mayEnd = useMay("admin");
  const [warning, setWarning] = useState<string>();
  const open = tasks.filter(unfinished);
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
        const asset = desk.asset(task.assetId)!;
        const stale = asset.staleWork?.taskIds.includes(task.id);
        return (
          <div className="row work-row" key={task.id}>
            <img src={symbolUrl(assetSymbol(asset).sidc)} alt="" />
            <button className="text-button" onClick={() => useUi.getState().select({ type: "asset", id: asset.id })}>{asset.name}</button>
            <span data-tone={stale ? "warn" : undefined}>{taskName(task)}, {task.execution.state}{stale && " · Stale"}</span>
            {task.execution.cancelRequested ? <span data-tone="warn">Cancelling</span>
              : <button className="text-button" disabled={!may} onClick={() => ask({ type: "cancel", taskId: task.id })}>Cancel</button>}
          </div>
        );
      })}
      {warning
        ? <Sure question="End this Run for everyone?" note={[open.length === 1 ? "1 Task is unfinished." : open.length > 1 && open.length + " Tasks are unfinished.", warning].filter(Boolean).join(" ")}
          act={["End Run", () => void ask({ type: "endRun", run })]} cancel={() => setWarning(undefined)} />
        : <div className="commands">
          {waiting.length > 1 && <button disabled={!may} onClick={() => waiting.forEach(task => void ask({ type: "cancel", taskId: task.id }))}>Cancel all Tasks</button>}
          <button disabled={!mayEnd} onClick={review}>End Run</button>
        </div>}
    </section>
  );
}

function Account() {
  const live = useLive();
  return (
    <section>
      <h3>Account</h3>
      <Facts rows={[["User", me.username], ["Role", roleName[me.role]]]} />
      <div className="commands"><button disabled={!live} onClick={signOut}>Sign out</button></div>
    </section>
  );
}

/** How far it is across and from top to bottom. */
function sides({ west, east, south, north }: Outline) {
  const latitude = (south + north) / 2;
  return `${distance(metres({ latitude, longitude: west }, { latitude, longitude: east }))} × ${distance(metres({ latitude: south, longitude: west }, { latitude: north, longitude: west }))}`;
}

function Offline({ view }: { view: MapView }) {
  const area = usePicture(p => p.area);
  const may = useMay("admin");
  const boxing = useUi(ui => ui.boxing), box = boxing?.outline;
  const stop = () => useUi.setState({ boxing: undefined });
  const keep = async (outline: Outline) => { if (await ask({ type: "selectArea", outline })) stop(); };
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
          <button className="primary" disabled={!may || !box} onClick={() => box && keep(box)}>Download</button>
        </> : <>
          {area && <button onClick={() => { useUi.setState({ layers: { ...useUi.getState().layers, offline: true } }); view.showArea(area.outline); }}>Show on map</button>}
          <button disabled={!may} onClick={() => useUi.setState({ boxing: {}, follow: undefined })}>Choose area</button>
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
        {desk.mode !== "open" && <Account />}
        <Log />
      </div>
    </>
  );
}

type Managed = Extract<Gateway, { settings: unknown }>;
type Setting = Managed["settings"][string];
/** One setting the Gateway described itself. It shows the value the Gateway confirmed until another is typed. */
function SettingRow({ gateway, target, name, setting, edit }: {
  gateway: Gateway; target: "gateway" | "fieldlink"; name: string; setting: Setting; edit?: Edit;
}) {
  const may = useMay("admin") && gateway.contact.status === "yes";
  const [text, setText] = useState<string>();
  const outcome = edit?.outcome;
  const waiting = outcome?.status === "relayed";
  const refused = outcome && "reason" in outcome && edit.value === text ? outcome.reason : undefined;
  const { value, unit, description, requiresRestart } = setting;
  useEffect(() => { if (outcome?.status === "succeeded") setText(undefined); }, [outcome]);
  const save = (value: string | number | boolean) => void ask({ type: "manageGateway", gatewayId: gateway.id, action: { type: "edit", target, setting: name, value } });
  const valid = typeof value !== "number" || Number.isFinite(Number(text));
  const changed = text !== undefined && text.trim() !== "" && text !== String(value);
  return (
    <form className="setting" onSubmit={e => { e.preventDefault(); if (changed && valid) save(typeof value === "number" ? Number(text) : text); }}>
      <label htmlFor={target + name}>{description}</label>
      {typeof value === "boolean"
        ? <input id={target + name} type="checkbox" checked={value} disabled={!may || waiting} onChange={e => save(e.target.checked)} />
        : <span><input id={target + name} inputMode={typeof value === "number" ? "numeric" : undefined} data-number={typeof value === "number"} value={text ?? String(value)} disabled={!may || waiting}
          onChange={e => setText(typeof value === "number" ? e.target.value.replace(/[^\d.-]/g, "") : e.target.value)}
          onKeyDown={e => { if (e.key === "Escape" && text !== undefined) { e.stopPropagation(); setText(undefined); } }} /> {unit}</span>}
      {waiting ? <p data-tone="warn">Awaiting {gateway.name}</p> : refused ? <p data-tone="bad">{refused}</p>
        : changed ? <p>{requiresRestart && <span>Used after a restart</span>}<button className="text-button" disabled={!valid}>Save</button></p>
          : requiresRestart && edit?.unused && <p data-tone="warn">Used after a restart</p>}
    </form>
  );
}

export function GatewayDetails({ id }: { id: string }) {
  const gateway = usePicture(() => desk.gateway(id));
  const assets = usePicture(p => p.assets);
  const { events } = useActivity();
  const now = useNow();
  const may = useMay("admin");
  const [asking, setAsking] = useState<"gateway" | "fieldlink">();
  const { edits, restarting } = useMemo(() => changesTo(events, id), [events, id]);
  if (!gateway) return null;
  const link = "fieldlink" in gateway ? gateway.fieldlink : undefined;
  const lost = gateway.contact.status !== "yes";
  const own = assets.filter(a => gateway.assetIds.includes(a.id)).sort((a, b) => a.name.localeCompare(b.name));
  const reached = own.filter(a => a.contact.status === "yes").length;
  const settings = "settings" in gateway ? (["gateway", "fieldlink"] as const).flatMap(target =>
    Object.entries((target === "gateway" ? gateway : gateway.fieldlink).settings)
      .map(([name, setting]) => ({ target, name, setting, edit: edits[target].get(name) }))) : [];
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
          <button disabled={!may || lost || restarting} onClick={() => setAsking("gateway")}>Restart</button>
          <button disabled={!may || lost || restarting} onClick={() => setAsking("fieldlink")}>Restart Fieldlink</button>
        </div>}
      <div className="scroll">
        <Facts rows={[
          ["Last contact", gateway.contact.lastContactAt && age(now - Date.parse(gateway.contact.lastContactAt)) + " ago"],
          ["Fieldlink", link?.type.toUpperCase()],
          ...Object.values(link?.diagnostics ?? {}).map(({ description, value, unit }): [string, string] => [description, [value, unit].filter(part => part !== undefined).join(" ")]),
        ]} />
        {settings.length > 0 && <section><h3>Settings</h3>{settings.map(one => <SettingRow key={one.target + one.name} gateway={gateway} {...one} />)}</section>}
        <section><h3>Assets</h3>{own.map(asset => <AssetTab key={asset.id} asset={asset} />)}</section>
        <Log id={id} />
      </div>
    </>
  );
}

const roleName = { observer: "Observer", operator: "Operator", admin: "Admin" } as const;
export function DeviceDetails({ id }: { id: string }) {
  const device = useSystem(s => s.devices.find(d => d.id === id));
  const { events } = useActivity();
  const may = useMay("admin");
  if (!device) return null;
  const here = id === me.id;
  const joined = events.findLast(e => e.type === "connected" && e.actor.id === id);
  const connected = device.contact.status === "yes";
  return (
    <>
      <Head item={{ type: "device", id }} mark={marks.device} name={device.name} state={connected ? "Connected" : "Disconnected"} kind={roleName[device.role]} />
      {!here && connected && <div className="commands"><button disabled={!may} onClick={() => ask({ type: "disconnectDevice", deviceId: id })}>Disconnect</button></div>}
      <div className="scroll">
        <Facts rows={[["User", device.username], ["Device", here && "This browser"], ["Connected", connected && joined && "Since " + clock(timeOf(joined))]]} />
        <Log id={id} />
      </div>
    </>
  );
}

export function PluginDetails({ id }: { id: string }) {
  const plugin = usePicture(() => desk.plugin(id));
  const allowed = usePicture(() => desk.mayCommandAssets(id) ?? false);
  const sightings = usePicture(p => p.sightings);
  const may = useMay("admin");
  const now = useNow();
  if (!plugin) return null;
  const own = sightings.filter(s => s.measurement.sourceId === id);
  const { status, lastContactAt } = plugin.contact;
  return (
    <>
      <Head item={{ type: "plugin", id }} mark={marks.plugin} name={plugin.name} state={<span data-tone={status === "yes" ? undefined : "bad"}>{status === "yes" ? "Connected" : "Lost"}</span>} kind={"Plugin " + id} />
      <div className="scroll">
        {hasRole("admin") && <label className="row check-row bordered" title="Lets it send Tasks to Assets and cancel them">
          <span>May command Assets</span>
          <input type="checkbox" checked={allowed} disabled={!may} onChange={e => void ask({ type: "setPluginControl", pluginId: plugin.id, mayCommandAssets: e.target.checked })} />
        </label>}
        <Facts rows={[
          ["Last contact", lastContactAt && age(now - Date.parse(lastContactAt)) + " ago"],
          ["Jobs", plugin.pluginJobTypes.map(({ label }) => label).join(", ") || "None"],
        ]} />
        {own.length > 0 && <section><h3>Observations</h3>{own.map(sighting => <ObservationTab key={idOf(sighting)} sighting={sighting} />)}</section>}
        <Log id={id} />
      </div>
    </>
  );
}

export function SourceDetails({ id }: { id: SourceId }) {
  const { sources, keys } = useSystem();
  const area = usePicture(p => p.area);
  if (!sources) return null;
  const { provider, credits, maxZoom } = sources[id];
  return (
    <>
      <Head item={{ type: "source", id }} mark={marks[id]} name={sourceName[provider]} state="Map source" kind={supplies[id]} />
      <div className="scroll">
        <Facts rows={[
          ["Finest level", "Zoom " + maxZoom],
          ["Key", keys && (keys[id].keySet ? "Set" : "Not needed")],
          ["Offline area", area ? area.status === "ready" ? "Saved" : area.percent + "% saved" : "None chosen"],
          ["Credit", credits.map(({ name, url }) => <a key={url} href={url} target="_blank" rel="noreferrer">{name}</a>)],
        ]} />
      </div>
    </>
  );
}

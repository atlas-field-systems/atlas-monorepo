// A drawing only this device has, and a Geo feature everyone sees. Both are the same thing to look at and to change.
import { Crosshair } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useEvents, usePicture } from "../core";
import { change, remove, shapeName, useDrawings, useSketch, type Geometry, type Look } from "../drawings";
import { clock, distance, place } from "../format";
import { lengthOf, middleOf } from "../geo";
import type { MapView } from "../map";
import { featureColors } from "../map/symbols";
import { restructure } from "../moves";
import { useUi } from "../ui";
import { ask, timeOf } from "../work";
import { FeatureMark, sizeOf } from "./features";
import { Facts, Head } from "./list";

type Changed = (fields: Partial<Look>) => void;
/** Nothing about a shape can change while it is on its way. The answer would undo it. */
async function submitShape(request: Parameters<typeof ask>[0]) {
  useUi.setState({ sending: true });
  try { return await ask(request); } finally { useUi.setState({ sending: false }); }
}
/** Enter and Escape only leave the field. Everything typed is kept already. */
function leave(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key !== "Enter" && event.key !== "Escape") return;
  event.stopPropagation();
  event.currentTarget.blur();
}
/** The only thing that can go wrong with a shape once it has all its corners. */
const Crossed = () => <p className="note" data-tone="warn">The outline crosses itself.</p>;

function Name({ label, fresh, onChange }: { label: string; /** Nobody named it yet. */ fresh?: boolean; onChange: Changed }) {
  const input = useRef<HTMLInputElement>(null), before = useRef(label), sending = useUi(u => u.sending);
  useEffect(() => { if (fresh) input.current!.select(); }, []);
  return <input className="title" aria-label="Name" ref={input} readOnly={sending} value={label} onChange={e => onChange({ label: e.target.value })}
    onFocus={() => { before.current = label; }} onBlur={() => { if (!label.trim()) onChange({ label: before.current }); }}
    onKeyDown={leave} />;
}

function Colors({ colour, onChange }: { colour: Look["colour"]; onChange: Changed }) {
  const sending = useUi(u => u.sending);
  return (
    <div className="colors" role="radiogroup" aria-label="Color">
      {(Object.keys(featureColors) as Look["colour"][]).map(name => (
        <button key={name} role="radio" title={name[0].toUpperCase() + name.slice(1)} aria-checked={name === colour} disabled={sending} style={{ background: featureColors[name] }} onClick={() => onChange({ colour: name })} />
      ))}
    </div>
  );
}
const Note = ({ note = "", onChange }: { note?: string; onChange: Changed }) =>
  <input className="note-input" aria-label="Note" readOnly={useUi(u => u.sending)} value={note} placeholder="Add a note" onChange={e => onChange({ note: e.target.value || undefined })} onKeyDown={leave} />;

/** Deleting cannot be undone, so it asks first. */
function Sure({ name, shared, onCancel, onDelete }: { name: string; shared?: boolean; onCancel(): void; onDelete(): void }) {
  const live = usePicture(p => p.status === "live"), cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current!.focus(), []);
  return (
    <div className="commands" role="alertdialog" aria-label="Delete" onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}>
      <p>Delete {name}{shared && " for everyone"}?</p>
      <button ref={cancel} onClick={onCancel}>Cancel</button>
      <button className="primary" disabled={shared && !live} onClick={onDelete}>Delete</button>
    </div>
  );
}

const extent = (geometry: Geometry): [string, ReactNode][] => [
  ["Outline", geometry.type === "Polygon" && distance(lengthOf(geometry.coordinates[0]))],
  ["Middle", geometry.type !== "Point" && place(middleOf(geometry))],
];
const Center = ({ geometry, view }: { geometry: Geometry; view: MapView }) =>
  <button className="icon-button" title="Center on map" onClick={() => view.look(middleOf(geometry))}><Crosshair /></button>;

export function DrawingDetails({ id, view }: { id: string; view: MapView }) {
  const drawing = useDrawings(all => all.find(d => d.id === id));
  const now = useSketch(s => s.now?.id === id ? s.now : undefined);
  const live = usePicture(p => p.status === "live");
  const [asking, setAsking] = useState(false), sending = useUi(u => u.sending);
  if (!drawing) return null;
  const { label, colour, note, geometry } = drawing;
  const edit: Changed = fields => change(id, fields);
  async function share() {
    const reply = await submitShape({ type: "createFeature", feature: { label: label.trim(), colour, ...(note && { note }), geometry } });
    if (reply?.type !== "accepted" || !("featureId" in reply)) return;
    const { selected, select, open } = useUi.getState(), { featureId } = reply;
    restructure(() => { // The shared one takes its place.
      if (selected?.id === id) select({ type: "feature", id: featureId }, open);
      remove(id);
    });
  }
  return (
    <>
      <Head item={{ type: "drawing", id }} mark={<FeatureMark feature={drawing} />} state={sizeOf(geometry)} kind={shapeName[geometry.type]}
        name={<Name label={label} fresh={/^(Point|Line|Area) \d+$/.test(label)} onChange={edit} />} tools={<Center geometry={geometry} view={view} />} />
      {asking ? <Sure name={label} onCancel={() => setAsking(false)} onDelete={() => { useUi.getState().select(); remove(id); }} /> : (
        <div className="commands">
          <button className="primary" disabled={!live || sending || !label.trim() || now?.crossed} title="Everyone sees it" onClick={share}>Share</button>
          <button onClick={() => setAsking(true)}>Delete</button>
          {now?.crossed && <Crossed />}
        </div>
      )}
      <div className="scroll">
        <Facts of="shape" rows={[["Seen by", "Only this device"], ["Color", <Colors colour={colour} onChange={edit} />], ["Note", <Note note={note} onChange={edit} />], ...extent(geometry)]} />
      </div>
    </>
  );
}

export function FeatureDetails({ id, view }: { id: string; view: MapView }) {
  const feature = usePicture(p => p.features.find(f => f.id === id));
  const changing = useUi(u => u.changing?.id === id ? u.changing : undefined);
  const now = useSketch(s => s.now?.id === id ? s.now : undefined);
  const live = usePicture(p => p.status === "live");
  const events = useEvents();
  const [asking, setAsking] = useState(false), sending = useUi(u => u.sending);
  useEffect(() => { if (!feature && useUi.getState().selected?.id === id) useUi.getState().select(); }, [!feature]); // Someone deleted it.
  if (!feature) return null;
  const { label, colour, note } = changing ?? feature, geometry = now?.geometry ?? feature.geometry;
  const edit: Changed = fields => useUi.setState(({ changing }) => ({ changing: changing && { ...changing, ...fields } }));
  const turn = (changing?: Look & { id: string }) => restructure(() => useUi.setState({ changing }));
  const history = events.filter(e => (e.type === "featureCreated" || e.type === "featureReplaced") && e.feature.id === id);
  const by = (event?: typeof history[number]) => event && "actor" in event && event.actor !== "core" && `${clock(timeOf(event))} by ${event.actor.name}`;
  async function save() {
    const reply = await submitShape({ type: "replaceFeature", featureId: id, feature: { label: label.trim(), colour, ...(note && { note }), geometry } });
    if (reply?.type === "accepted" && useUi.getState().changing?.id === id) turn();
  }
  const rows: [string, ReactNode][] = changing
    ? [["Color", <Colors colour={colour} onChange={edit} />], ["Note", <Note note={note} onChange={edit} />]]
    : [["Note", note]];
  return (
    <>
      <Head item={{ type: "feature", id }} mark={<FeatureMark feature={{ colour, geometry }} />} state={sizeOf(geometry)} kind={shapeName[geometry.type] + " " + id}
        name={changing ? <Name label={label} onChange={edit} /> : label} tools={<Center geometry={geometry} view={view} />} />
      {asking ? <Sure name={label} shared onCancel={() => setAsking(false)} onDelete={() => { setAsking(false); void ask({ type: "deleteFeature", featureId: id }); }} />
        : changing ? (
          <div className="commands">
            <button className="primary" disabled={!live || sending || !label.trim() || now?.crossed} title="Everyone sees the change" onClick={save}>Save</button>
            <button onClick={() => turn()}>Cancel</button>
            {now?.crossed && <Crossed />}
          </div>
        ) : (
          <div className="commands">
            <button disabled={!live} onClick={() => turn({ id, label, colour, note })}>Edit</button>
            <button disabled={!live} onClick={() => setAsking(true)}>Delete</button>
          </div>
        )}
      <div className="scroll">
        <Facts of="shape" rows={[["Seen by", "Everyone"], ...rows, ...extent(geometry), ["Drawn", by(history[0])], ["Changed", history.length > 1 && by(history.at(-1))]]} />
      </div>
    </>
  );
}

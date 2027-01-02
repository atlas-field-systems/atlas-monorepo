import { sourceName, useActivity, useNow, usePicture, type Sighting } from "../core";
import { age, clock, minute, speed, stretch, ticksOf } from "../format";
import { sightingSymbol } from "../map/symbols";
import { useSeen } from "../seen";
import { idOf, sensorName, timeOf, titleOf, whereabouts } from "../sightings";
import { useTracks } from "../tracks";
import { useUi, type Selected } from "../ui";
import { timeOf as happened } from "../work";
import { Mark, PanelHead, Tab, useSearch } from "./list";

export function ObservationTab({ sighting }: { sighting: Sighting }) {
  const now = useNow();
  const { sourceId, sensor, confidence, location, velocity } = sighting.measurement;
  const source = usePicture(() => sourceName(sourceId));
  const item: Selected = { type: "sighting", id: idOf(sighting) };
  return (
    <Tab item={item} mark={<Mark item={item} sidc={sightingSymbol(sighting).sidc} />}
      kind={source + ", " + sensorName[sensor].toLowerCase()} fresh={age(now - timeOf(sighting))} name={titleOf(sighting)}
      info={[{ text: whereabouts(location), part: "where" }, velocity && { text: speed(Math.hypot(velocity.east, velocity.north)) }]}
      end={{ text: confidence === undefined ? undefined : Math.round(confidence * 100) + "%", part: "confidence" }} />
  );
}

/** What the map shows of them, and from which stretch of the Run. */
function Filter() {
  const now = useNow();
  const { layers, seen } = useUi();
  const first = useActivity(({ events }) => events.at(0));
  const start = first ? happened(first) : now;
  const from = seen.from ?? start, to = seen.to ?? now;
  const part = (time: number) => ((time - start) / Math.max(1, now - start)) * 100 + "%";
  const { ticks } = ticksOf(start, now - (now - start) * 0.1, (now - start) / 5);
  const range = { type: "range", min: start, max: now, step: 1000 } as const;
  return (
    <div className="filter">
      <label className="row check-row" title="When off, the map only shows Observations that belong to what you select">
        <span>Show on the map</span>
        <input type="checkbox" checked={layers.sightings} onChange={e => useUi.setState({ layers: { ...layers, sightings: e.target.checked } })} />
      </label>
      <div className="stretch-head">
        <span>Seen</span>
        {seen.from === undefined && seen.to === undefined
          ? <b>any time</b>
          : <><b>{stretch(seen)}</b><button className="text-button end" onClick={() => useUi.setState({ seen: {} })}>Any time</button></>}
      </div>
      <div className="stretch">
        <i style={{ left: part(from), right: `calc(100% - ${part(to)})` }} />
        {ticks.map(t => <time key={t} style={{ left: part(t) }}>{minute(t)}</time>)}
        <input {...range} aria-label="Seen after" aria-valuetext={clock(from)} value={from}
          onChange={e => { const from = Math.min(e.target.valueAsNumber, to); useUi.setState({ seen: { ...seen, from: from - start < 1000 ? undefined : from } }); }} />
        <input {...range} aria-label="Seen before" aria-valuetext={seen.to === undefined ? "now" : clock(seen.to)} value={to}
          onChange={e => { const to = Math.max(e.target.valueAsNumber, from); useUi.setState({ seen: { ...seen, to: now - to < 1500 ? undefined : to } }); }} />
      </div>
    </div>
  );
}

export function Observations() {
  const sightings = useSeen();
  usePicture(p => p.plugins);
  const search = useSearch();
  const shown = sightings.filter(s => {
    const { classification, sensor, sourceId, note } = s.measurement;
    return search.matches(classification.kind, classification.affiliation, sensorName[sensor], sourceName(sourceId), note, idOf(s));
  });
  return (
    <>
      <PanelHead name="Observations" search={search}><Filter /></PanelHead>
      <div className="scroll">{shown.map(s => <ObservationTab key={idOf(s)} sighting={s} />)}</div>
    </>
  );
}

export function Tracks() {
  const now = useNow();
  const tracks = useTracks();
  const search = useSearch();
  return (
    <>
      <PanelHead name="Tracks" search={search} />
      <div className="scroll">
        {tracks.filter(t => search.matches(t.name, t.kind)).map(track => (
          <Tab key={track.id} item={{ type: "track", id: track.id }} mark={<Mark item={{ type: "track", id: track.id }} sidc={sightingSymbol(track.from[0]).sidc} />}
            kind={track.name} fresh={age(now - track.time)} name={track.kind}
            info={[{ text: track.from.length === 1 ? "1 source" : track.from.length + " sources" }, track.speed !== undefined && { text: speed(track.speed) }]}
            end={{ text: `± ${track.accuracy} m` }} />
        ))}
      </div>
    </>
  );
}

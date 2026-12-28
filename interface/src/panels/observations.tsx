import { useNow, usePicture, type Sighting } from "../core";
import { age, speed } from "../format";
import type { MapView } from "../map";
import { sightingSymbol, symbolUrl } from "../map/symbols";
import { idOf, useTracks } from "../tracks";
import { PanelHead, Tab, useSearch } from "./list";

export function ObservationTab({ sighting, view }: { sighting: Sighting; view: MapView }) {
  const now = useNow();
  const { sourceId, classification, confidence, observedAt, location, velocity } = sighting.measurement;
  const source = usePicture(p => p.assets.find(a => a.id === sourceId)?.name ?? sourceId);
  return (
    <Tab item={{ type: "sighting", id: idOf(sighting) }} mark={<img src={symbolUrl(sightingSymbol(sighting).sidc)} alt="" />}
      kind={"Observation " + idOf(sighting)} fresh={age(now - Date.parse(observedAt))} name={classification.kind}
      info={[{ text: "From " + source }, velocity && { text: speed(Math.hypot(velocity.east, velocity.north)) }]}
      end={{ text: confidence === undefined ? undefined : Math.round(confidence * 100) + "%" }}
      onDoubleClick={() => location.form === "point" && view.look(location.position, 700, Math.max(view.map.getZoom(), 14.5))} />
  );
}

export function Observations({ view }: { view: MapView }) {
  const { sightings, assets } = usePicture();
  const search = useSearch();
  const shown = sightings.filter(s => search.matches(s.measurement.classification.kind, idOf(s), assets.find(a => a.id === s.measurement.sourceId)?.name));
  return (
    <>
      <PanelHead name="Observations" search={search} />
      <div className="scroll">{shown.map(s => <ObservationTab key={idOf(s)} sighting={s} view={view} />)}</div>
    </>
  );
}

export function Tracks({ view }: { view: MapView }) {
  const now = useNow();
  const tracks = useTracks();
  const search = useSearch();
  return (
    <>
      <PanelHead name="Tracks" search={search} />
      <div className="scroll">
        {tracks.filter(t => search.matches(t.name, t.kind)).map(track => (
          <Tab key={track.id} item={{ type: "track", id: track.id }} mark={<img src={symbolUrl(sightingSymbol(track.from[0]).sidc)} alt="" />}
            kind={track.name} fresh={age(now - track.time)} name={track.kind}
            info={[{ text: track.from.length === 1 ? "1 source" : track.from.length + " sources" }, track.speed !== undefined && { text: speed(track.speed) }]}
            end={{ text: `± ${track.accuracy} m` }}
            onDoubleClick={() => view.look(track.position, 700, Math.max(view.map.getZoom(), 14.5))} />
        ))}
      </div>
    </>
  );
}

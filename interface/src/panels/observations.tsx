import { useNow, usePicture, type Sighting } from "../core";
import { age, speed } from "../format";
import { sightingSymbol, symbolUrl } from "../map/symbols";
import { idOf, sensorName, timeOf, titleOf, whereabouts } from "../sightings";
import { useTracks } from "../tracks";
import { useNames } from "./activity";
import { PanelHead, Tab, useSearch } from "./list";

export function ObservationTab({ sighting }: { sighting: Sighting }) {
  const now = useNow();
  const names = useNames();
  const { sourceId, sensor, confidence, location, velocity } = sighting.measurement;
  return (
    <Tab item={{ type: "sighting", id: idOf(sighting) }} mark={<img src={symbolUrl(sightingSymbol(sighting).sidc)} alt="" />}
      kind={names(sourceId) + ", " + sensorName[sensor].toLowerCase()} fresh={age(now - timeOf(sighting))} name={titleOf(sighting)}
      info={[{ text: whereabouts(location) }, velocity && { text: speed(Math.hypot(velocity.east, velocity.north)) }]}
      end={{ text: confidence === undefined ? undefined : Math.round(confidence * 100) + "%" }} />
  );
}

export function Observations() {
  const sightings = usePicture(p => p.sightings);
  const names = useNames();
  const search = useSearch();
  const shown = sightings.filter(s => {
    const { classification, sensor, sourceId, note } = s.measurement;
    return search.matches(classification.kind, classification.affiliation, sensorName[sensor], names(sourceId), note, idOf(s));
  });
  return (
    <>
      <PanelHead name="Observations" search={search} />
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
          <Tab key={track.id} item={{ type: "track", id: track.id }} mark={<img src={symbolUrl(sightingSymbol(track.from[0]).sidc)} alt="" />}
            kind={track.name} fresh={age(now - track.time)} name={track.kind}
            info={[{ text: track.from.length === 1 ? "1 source" : track.from.length + " sources" }, track.speed !== undefined && { text: speed(track.speed) }]}
            end={{ text: `± ${track.accuracy} m` }} />
        ))}
      </div>
    </>
  );
}

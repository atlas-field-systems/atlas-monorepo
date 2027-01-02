import { Crosshair } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { sourceName, useActivity, useAsset, useNow, usePicture, type Sighting } from "../core";
import { age, clock, degrees, distance, meters, minute, place, speed, stretch, ticksOf, whole } from "../format";
import { areaOf } from "../geo";
import type { MapView } from "../map";
import { sightingSymbol } from "../map/symbols";
import { openReports, useReports, useSeen } from "../seen";
import { idOf, landingOf, sensorName, size, spotOf, timeOf, titleOf, whereabouts } from "../sightings";
import { useTracks } from "../tracks";
import { useUi, type Selected } from "../ui";
import { timeOf as happened } from "../work";
import { Facts, Head, Mark, PanelHead, Tab, useSearch } from "./list";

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

export function SightingDetails({ id, view }: { id: string; view: MapView }) {
  const latest = usePicture(p => p.sightings.find(s => idOf(s) === id));
  const sighting = useSeen(seen => seen.find(s => idOf(s) === id)) ?? latest;
  const source = useAsset(sighting?.measurement.sourceId);
  const name = usePicture(() => sighting && sourceName(sighting.measurement.sourceId));
  const now = useNow();
  const reports = useReports(all => all[id]);
  useEffect(() => { if (latest) openReports(latest); }, [id, !latest]);
  if (!sighting) return null;
  const { classification, location, confidence, sensor, velocity, note } = sighting.measurement;
  const spot = spotOf(location);
  const landing = landingOf(sighting);
  const item: Selected = { type: "sighting", id };
  const altitude = location.form === "point" ? location.position.altitude : location.form === "area" ? location.altitude : undefined;
  const margin = "altitudeError" in location.uncertainty && location.uncertainty.altitudeError;
  const rows: [string, ReactNode][] = [
    ["Seen by", source && <button className="text-button" onClick={() => useUi.getState().select({ type: "asset", id: source.id })}>{source.name}</button> || name],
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
    ["First seen", reports && clock(timeOf(reports[0]!))],
    ["Last seen", clock(timeOf(sighting)) + ", " + age(now - timeOf(sighting)) + " ago"],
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

export function TrackDetails({ id, view }: { id: string; view: MapView }) {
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
          ["First seen", reports.length > 0 && clock(Math.min(...reports.map(timeOf)))],
          ["Last seen", clock(track.time) + ", " + age(now - track.time) + " ago"],
          ["Reports", whole(reports.length)],
        ]} />
        <h3>Built from</h3>
        {track.from.map(sighting => <ObservationTab key={idOf(sighting)} sighting={sighting} />)}
      </div>
    </>
  );
}

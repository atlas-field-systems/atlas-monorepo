import { keys } from "../keys";
import { MapPin, Pentagon, Ruler, Spline } from "lucide-react";
import { useNow, usePicture, type Feature } from "../core";
import { featureColors, begin, tools, useDrawings, useSketch, type Drawing, type Geometry } from "../drawings";
import { age, distance, place } from "../format";
import { areaOf, lengthOf, middleOf } from "../geo";
import { size } from "../sightings";
import { useUi } from "../ui";
import { PanelHead, Tab, useSearch } from "./list";

const icons = { Point: MapPin, LineString: Spline, Polygon: Pentagon, measure: Ruler };
export function sizeOf(geometry: Geometry) {
  if (geometry.type === "Point") return place(middleOf(geometry));
  if (geometry.type === "LineString") return distance(lengthOf(geometry.coordinates));
  return size(areaOf(geometry.coordinates));
}
export function FeatureMark({ feature }: { feature: Pick<Feature, "geometry" | "colour"> }) {
  const Icon = icons[feature.geometry.type];
  return <Icon style={{ color: featureColors[feature.colour] }} />;
}

/** Puts something new on the map. Pressing the one in use again stops it. */
function Tools() {
  const using = useUi(u => u.tool?.kind);
  return (
    <div className="commands tools">
      {keys(icons).map(kind => {
        const Icon = icons[kind];
        return <button key={kind} aria-pressed={using === kind} onClick={() => using === kind ? useUi.setState({ tool: undefined }) : begin(kind)}><Icon />{tools[kind].name}</button>;
      })}
    </div>
  );
}

function DrawingTab({ drawing }: { drawing: Drawing }) {
  const now = useSketch(s => s.now);
  const geometry = now?.id === drawing.id ? now.geometry : drawing.geometry;
  return <Tab item={{ type: "drawing", id: drawing.id }} mark={<FeatureMark feature={drawing} />} kind={tools[geometry.type].name} name={drawing.label} info={[{ text: sizeOf(geometry) }]} />;
}

export function Features() {
  const now = useNow();
  const features = usePicture(p => p.features);
  const drawings = useDrawings();
  const search = useSearch();
  const mine = drawings.filter(d => search.matches(d.label, d.note, tools[d.geometry.type].name));
  return (
    <>
      <PanelHead name="Geo features" search={search}><Tools /></PanelHead>
      <div className="scroll">
        {mine.length > 0 && <>
          <h3>Only on this device</h3>
          {mine.map(drawing => <DrawingTab key={drawing.id} drawing={drawing} />)}
          <h3>Shared</h3>
        </>}
        {features.filter(f => search.matches(f.label, f.note, f.id, tools[f.geometry.type].name)).map(feature => (
          <Tab key={feature.id} item={{ type: "feature", id: feature.id }} mark={<FeatureMark feature={feature} />}
            kind={tools[feature.geometry.type].name + " " + feature.id} fresh={age(now - Date.parse(feature.attribution.createdAt))} name={feature.label}
            info={[{ text: sizeOf(feature.geometry) }]} />
        ))}
      </div>
    </>
  );
}

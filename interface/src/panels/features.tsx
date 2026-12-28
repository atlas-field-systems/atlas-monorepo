import { MapPin, Pentagon, Spline } from "lucide-react";
import { useNow, usePicture, type Feature } from "../core";
import { age, distance, place } from "../format";
import { areaOf, lengthOf, middleOf } from "../geo";
import { featureColors } from "../map/symbols";
import { size } from "../sightings";
import { PanelHead, Tab, useSearch } from "./list";

export const shapeName = { Point: "Point", LineString: "Line", Polygon: "Area" } as const;
export function sizeOf({ geometry }: Feature) {
  if (geometry.type === "Point") return place(middleOf(geometry));
  if (geometry.type === "LineString") return distance(lengthOf(geometry.coordinates));
  return size(areaOf(geometry.coordinates));
}
export function FeatureMark({ feature }: { feature: Feature }) {
  const Icon = { Point: MapPin, LineString: Spline, Polygon: Pentagon }[feature.geometry.type];
  return <Icon style={{ color: featureColors[feature.colour] }} />;
}

export function Features() {
  const now = useNow();
  const features = usePicture(p => p.features);
  const search = useSearch();
  return (
    <>
      <PanelHead name="Geo features" search={search} />
      <div className="scroll">
        {features.filter(f => search.matches(f.label, f.note, f.id, shapeName[f.geometry.type])).map(feature => (
          <Tab key={feature.id} item={{ type: "feature", id: feature.id }} mark={<FeatureMark feature={feature} />}
            kind={shapeName[feature.geometry.type] + " " + feature.id} fresh={age(now - Date.parse(feature.attribution.createdAt))} name={feature.label}
            info={[{ text: sizeOf(feature) }]} />
        ))}
      </div>
    </>
  );
}

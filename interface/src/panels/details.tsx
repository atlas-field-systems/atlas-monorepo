import type { MapView } from "../map";
import type { Selected } from "../ui";
import { Access, KeyDetails, PersonDetails } from "./access";
import { AssetDetails } from "./asset-details";
import { SightingDetails, TrackDetails } from "./observations";
import { DrawingDetails, FeatureDetails } from "./shapes";
import { DeviceDetails, GatewayDetails, PluginDetails, SourceDetails } from "./system";

const details = {
  asset: AssetDetails, sighting: SightingDetails, track: TrackDetails, feature: FeatureDetails, drawing: DrawingDetails,
  gateway: GatewayDetails, device: DeviceDetails, plugin: PluginDetails, access: Access, person: PersonDetails, key: KeyDetails,
};

export function Details({ item: { type, id }, view }: { item: Selected; view: MapView }) {
  if (type === "file") return null; // It has the rest of its screen.
  if (type === "source") return <SourceDetails id={id} />;
  const Panel = details[type];
  return <Panel id={id} view={view} />;
}

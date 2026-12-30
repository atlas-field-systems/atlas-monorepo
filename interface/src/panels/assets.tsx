import { openTrail, report, useCurrentFix, useNow, useEvents, usePicture, type Asset } from "../core";
import { meters, reportAge, speed } from "../format";
import { assetSymbol } from "../map/symbols";
import type { Selected } from "../ui";
import { battery, doing, typeName } from "../state";
import { Mark, PanelHead, Tab, useSearch } from "./list";

export function AssetTab({ asset, search }: { asset: Asset; search?: ReturnType<typeof useSearch> }) {
  const now = useNow();
  const events = useEvents();
  const tasks = usePicture(p => p.tasks);
  const fix = useCurrentFix(asset.id);
  const state = doing(asset, tasks, fix, events);
  if (search && !search.matches(asset.name, asset.id, typeName[asset.description.type], state.text)) return null;
  const position = report(asset, "position");
  const reached = asset.contact.status === "yes";
  const item: Selected = { type: "asset", id: asset.id };
  return (
    <Tab item={item} mark={<Mark item={item} sidc={assetSymbol(asset).sidc} />}
      kind={typeName[asset.description.type] + " " + asset.id} fresh={position && reportAge(now, position.measuredAt)} name={asset.name}
      info={[{ ...state, part: "state" }, reached && fix?.speed !== undefined && fix.speed > 0.3 && { text: speed(fix.speed), part: "Speed" }, reached && fix?.altitude !== undefined && { text: meters(fix.altitude), part: "Altitude" }]}
      end={{ ...battery(asset), part: "Battery" }} onNear={() => openTrail(asset.id)} /* Its history is there by the time of the click. */ />
  );
}

export function Assets() {
  const assets = usePicture(p => p.assets);
  const search = useSearch();
  const shown = assets.toSorted((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <PanelHead name="Assets" search={search} />
      <div className="scroll">{shown.map(asset => <AssetTab key={asset.id} asset={asset} search={search} />)}</div>
    </>
  );
}

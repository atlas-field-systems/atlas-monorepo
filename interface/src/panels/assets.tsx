import { openTrail, report, useMotion, useNow, usePicture, type Asset } from "../core";
import { age, meters, speed } from "../format";
import { assetSymbol } from "../map/symbols";
import type { Selected } from "../ui";
import { battery, doing, typeName } from "../state";
import { Mark, PanelHead, Tab, useSearch } from "./list";

export function AssetTab({ asset }: { asset: Asset }) {
  const now = useNow();
  const tasks = usePicture(p => p.tasks);
  const fix = useMotion(m => m[asset.id]?.last);
  const state = doing(asset, tasks, fix);
  const position = report(asset, "position");
  const reached = asset.contact.status === "yes";
  const item: Selected = { type: "asset", id: asset.id };
  return (
    <Tab item={item} mark={<Mark item={item} sidc={assetSymbol(asset).sidc} />}
      kind={typeName[asset.description.type] + " " + asset.id} fresh={position && age(now - Date.parse(position.measuredAt))} name={asset.name}
      info={[{ ...state, part: "state" }, reached && fix && fix.speed > 0.3 && { text: speed(fix.speed), part: "Speed" }, reached && fix?.altitude !== undefined && { text: meters(fix.altitude), part: "Altitude" }]}
      end={{ ...battery(asset), part: "Battery" }} onNear={() => openTrail(asset.id)} /* Its history is there by the time of the click. */ />
  );
}

export function Assets() {
  const { assets, tasks } = usePicture();
  const search = useSearch();
  const shown = assets
    .filter(a => search.matches(a.name, a.id, typeName[a.description.type], doing(a, tasks).text))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <PanelHead name="Assets" search={search} />
      <div className="scroll">{shown.map(asset => <AssetTab key={asset.id} asset={asset} />)}</div>
    </>
  );
}

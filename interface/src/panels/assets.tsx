import { openTrail, report, retryTrail, useCurrentFix, useNow, usePicture, type Asset } from "../core";
import { meters, reportAge, speed } from "../format";
import { assetSymbol } from "../map/symbols";
import { useUi, type Selected } from "../ui";
import { battery, contactName, doing, typeName } from "../state";
import { Mark, PanelHead, Tab, useSearch } from "./list";

export function useAssetSummary(asset: Asset) {
  const now = useNow(), fix = useCurrentFix(asset.id);
  const state = asset.contact.status === "unknown" ? { text: contactName[asset.contact.status] } : doing(asset, fix);
  const position = report(asset, "position");
  const live = asset.contact.status === "yes" ? fix : undefined;
  const item: Selected = { type: "asset", id: asset.id };
  const info = [
    { ...state, part: "state" },
    live?.speed !== undefined && live.speed > 0.3 && { text: speed(live.speed), part: "Speed" },
  ];
  return {
    item, name: asset.name, mark: <Mark item={item} sidc={assetSymbol(asset).sidc} />,
    info, end: { ...battery(asset), part: "Battery" }, fresh: position && reportAge(now, position.measuredAt),
    state, altitude: live?.altitude,
  };
}

export function AssetTab({ asset, search }: { asset: Asset; search?: ReturnType<typeof useSearch> }) {
  const { state, altitude, info, ...summary } = useAssetSummary(asset);
  const kind = typeName[asset.description.type];
  if (search && !search.matches(asset.name, asset.id, kind, state.text)) return null;
  if (altitude !== undefined) info.push({ text: meters(altitude), part: "Altitude" });
  function near() {
    if (useUi.getState().selected?.id !== asset.id) retryTrail(asset.id);
    openTrail(asset.id);
  }
  return <Tab {...summary} info={info} kind={kind + " " + asset.id} onNear={near} />;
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

import { keys } from "./keys";
import { useEffect, useRef, useState } from "react";
import { actionsFor } from "./commands";
import { currentFix, desk, hasRole, signOut, useAsset, useMotion, useMay, usePicture, useTrails } from "./core";
import { begin, tools } from "./drawings";
import type { MapView } from "./map";
import { assetSymbol, symbolUrl } from "./map/symbols";
import { doing, typeName } from "./state";
import { layerNames, menuOn, panelNames, screenName, useUi } from "./ui";

type Entry = { text: string; note?: string; image?: string; /** More words that find it. */ also?: string; run(): void };

export function Palette({ view }: { view: MapView }) {
  const { assets, files } = usePicture();
  const motion = useMotion();
  const trails = useTrails();
  const layers = useUi(u => u.layers);
  const may = useMay("operator");
  const selected = useAsset(useUi(u => u.selected?.type === "asset" ? u.selected.id : undefined));
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  const close = () => useUi.setState({ palette: false });

  const { screen, go, select, toggle } = useUi.getState();
  const entries: Entry[] = !selected || !may || screen === "home" ? [] : actionsFor(selected).filter(action => !action.waiting).map(({ text, run }) => ({ text, note: selected.name, run }));
  entries.push(...assets.map((asset): Entry => ({
    text: asset.name, note: doing(asset, currentFix(motion[asset.id], trails[asset.id])).text, image: symbolUrl(assetSymbol(asset).sidc), also: typeName[asset.description.type] + " " + asset.id,
    run() {
      if (screen === "map") useUi.setState({ panel: "assets" });
      select({ type: "asset", id: asset.id });
      const fix = motion[asset.id]?.last;
      if (fix && screen === "map") view.look(fix, 800, Math.max(view.map.getZoom(), 14));
    },
  })));
  if (selected && (screen === "map" || screen === "system")) entries.push({ text: "Full screen", note: selected.name, run: () => go("asset", { type: "asset", id: selected.id }) });
  entries.push(...files.map(({ id, name }): Entry => ({ text: name, note: "File " + id, run: () => select({ type: "file", id }) })));
  for (const to of keys(screenName))
    if (to !== screen) entries.push({ text: "Go to " + screenName[to], run: () => go(to) });
  entries.push({ text: "Show all Assets", run: () => view.showAll() });
  for (const kind of keys(tools)) entries.push({ text: tools[kind].action, run: () => begin(kind) });
  for (const panel of keys(panelNames))
    entries.push({ text: "Open " + panelNames[panel], run: () => go("map", undefined, () => { if (menuOn(useUi.getState()) !== panel) toggle(panel); }) });
  for (const layer of keys(layerNames))
    entries.push({ text: (layers[layer] ? "Hide " : "Show ") + layerNames[layer].toLowerCase(), run: () => useUi.setState({ layers: { ...layers, [layer]: !layers[layer] } }) });
  if (desk.mode !== "open" && hasRole("admin")) entries.push({ text: "People and keys", run: () => select({ type: "access", id: "access" }) });
  if (desk.mode !== "open") entries.push({ text: "Sign out", run: signOut });
  const found = /^\s*(-?\d{1,2}(?:\.\d+)?)[\s,]+(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(query);
  const words = query.trim().toLowerCase();
  const results: Entry[] = found
    ? [{ text: `Go to ${found[1]}, ${found[2]}`, run: () => view.goTo({ latitude: Number(found[1]), longitude: Number(found[2]) }, 900, Math.max(12, view.map.getZoom())) }]
    : entries.filter(e => [e.text, e.note, e.also].join(" ").toLowerCase().includes(words)).slice(0, 12);
  const pick = (entry?: Entry) => { if (entry) { close(); entry.run(); } };

  return (
    <dialog className="palette" ref={dialog} onClose={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <input aria-label="Find" placeholder="Find an Asset, 35.9, -81.9 or an action" value={query} autoFocus
        onChange={e => { setQuery(e.target.value); setIndex(0); }}
        onKeyDown={e => {
          const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (move) { e.preventDefault(); setIndex((index + move + results.length) % results.length); }
          if (e.key === "Enter") { e.preventDefault(); pick(results[index]); }
        }} />
      <ul>
        {results.map((entry, i) => (
          <li key={entry.text + entry.note}>
            <button data-active={i === index} onMouseMove={() => setIndex(i)} onClick={() => pick(entry)}>
              {entry.image ? <img src={entry.image} alt="" /> : <i />}<b>{entry.text}</b><span>{entry.note}</span>
            </button>
          </li>
        ))}
        {!results.length && <li className="quiet-line">Nothing matches</li>}
      </ul>
    </dialog>
  );
}

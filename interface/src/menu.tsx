import { useEffect, useRef } from "react";
import { keys } from "./keys";
import { useAsset, useMay } from "./core";
import { begin, tools } from "./drawings";
import { place } from "./format";
import type { MapView } from "./map";
import { useUi } from "./ui";

export function MapMenu({ view }: { view: MapView }) {
  const menu = useUi(u => u.menu)!;
  const selected = useAsset(useUi(u => u.selected?.id));
  const may = useMay("operator");
  const screen = useUi(u => u.screen);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current!.querySelector("button")?.focus(), [menu]);
  const close = () => useUi.setState({ menu: undefined });
  const spot = { latitude: menu.latitude, longitude: menu.longitude };
  const mover = selected?.description.commands.includes("move-to") ? selected : undefined;
  const kinds = keys(tools).filter(kind => screen === "map" || kind === "measure");
  return (
    <div className="menu" role="menu" ref={box}
      style={{ left: Math.min(menu.x, innerWidth - 220), top: Math.min(menu.y, innerHeight - 40 - 30 * (Number(!!mover) + kinds.length + 4)) }}
      onKeyDown={e => {
        const buttons = [...box.current!.querySelectorAll("button")];
        const index = buttons.findIndex(button => button === document.activeElement);
        if (e.key === "ArrowDown") buttons[(index + 1) % buttons.length]!.focus();
        if (e.key === "ArrowUp") buttons.at(index - 1)!.focus();
      }}>
      <p>{place(menu)}</p>
      {mover && <>
        <button role="menuitem" disabled={!may} onClick={() => useUi.setState({ menu: undefined, draft: { assetId: mover.id, ...spot }, picking: undefined, tool: undefined })}>Move {mover.name} here</button>
        <hr />
      </>}
      {kinds.map(kind => <button role="menuitem" key={kind} onClick={() => { close(); begin(kind, spot); }}>{tools[kind].menu}</button>)}
      <hr />
      <button role="menuitem" onClick={() => { close(); void navigator.clipboard.writeText(place(menu)); }}>Copy position</button>
      <button role="menuitem" onClick={() => { close(); view.goTo(menu); }}>Center here</button>
    </div>
  );
}

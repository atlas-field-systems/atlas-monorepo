import { useEffect, useRef } from "react";
import { useAsset, usePicture } from "./core";
import { place } from "./format";
import type { MapView } from "./map";
import { useUi } from "./ui";

export function MapMenu({ view }: { view: MapView }) {
  const menu = useUi(u => u.menu)!;
  const selected = useAsset(useUi(u => u.selected?.id));
  const live = usePicture(p => p.status === "live");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current!.querySelector("button")?.focus(), [menu]);
  const { latitude, longitude } = menu;
  const close = () => useUi.setState({ menu: undefined });
  const send = (assetId: string) => useUi.setState({ draft: { assetId, latitude, longitude } });
  // Actions belong to the selection. Without one, only the general map tools show.
  const items: [string, () => void, boolean?][] = [];
  if (selected && (selected.description.commands as string[]).includes("move-to")) items.push([`Move ${selected.name} here`, () => send(selected.id), !live]);
  return (
    <div className="menu" role="menu" ref={box}
      style={{ left: Math.min(menu.x, innerWidth - 220), top: Math.min(menu.y, innerHeight - 40 - 30 * (items.length + 3)) }}
      onKeyDown={e => {
        const buttons = [...box.current!.querySelectorAll("button")];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "ArrowDown") buttons[(index + 1) % buttons.length].focus();
        if (e.key === "ArrowUp") buttons.at(index - 1)!.focus();
      }}>
      <p>{place(menu)}</p>
      {items.map(([text, run, off]) => <button role="menuitem" key={text} disabled={off} onClick={() => { close(); run(); }}>{text}</button>)}
      {items.length > 0 && <hr />}
      <button role="menuitem" onClick={() => { close(); void navigator.clipboard.writeText(place(menu)); }}>Copy position</button>
      <button role="menuitem" onClick={() => { close(); view.goTo(menu); }}>Center here</button>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { desk, useAsset, useMotion, usePicture } from "./core";
import { degrees, distance, meters, place } from "./format";
import { bearing, metres, type Point } from "./geo";
import type { MapView } from "./map";
import { useUi } from "./ui";
import { send } from "./work";

/** Keeps an element beside a place on the map while the map moves. */
export function useAnchor(view: MapView, point: Point) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const { map } = view;
    function put() {
      const box = ref.current!;
      const { x, y } = map.project([point.longitude, point.latitude]);
      const { clientWidth, clientHeight } = map.getContainer();
      const right = clientWidth - (document.querySelector(".details")?.clientWidth ?? 0) - 12;
      const left = x + 26 + box.offsetWidth > right ? x - 26 - box.offsetWidth : x + 26;
      const top = Math.min(clientHeight - box.offsetHeight - 130, Math.max(12, y - 40));
      box.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    }
    put();
    map.on("move", put);
    return () => { map.off("move", put); };
  });
  return ref;
}

export function SendTask({ view }: { view: MapView }) {
  const draft = useUi(u => u.draft)!;
  const asset = useAsset(draft.assetId)!;
  const tasks = usePicture(p => p.tasks);
  const live = usePicture(p => p.status === "live");
  const fix = useMotion(m => m[draft.assetId]?.last);
  const flies = fix?.altitude !== undefined;
  const [ground, setGround] = useState<number>();
  const [height, setHeight] = useState("100");
  const [refusal, setRefusal] = useState<string>();
  const form = useAnchor(view, draft);
  useEffect(() => {
    setGround(undefined);
    desk.heightAt(draft).then(setGround, () => {});
  }, [draft]);
  useEffect(() => form.current?.querySelector<HTMLElement>("input, .primary")?.focus(), []);

  const unfinished = tasks.filter(t => t.assetId === asset.id && ["pending", "queued", "running"].includes(t.execution.state));
  const last = unfinished.findLast(t => t.action.command === "move-to")?.action;
  const start = last?.command === "move-to" ? last.position : fix;
  const altitude = flies && ground !== undefined ? ground + Number(height) : undefined;
  const { maxAltitude } = asset.description.limits;
  const ready = live && (!flies || altitude !== undefined && height.trim() !== "");
  const close = () => useUi.setState({ draft: undefined });

  async function submit(doItNow: boolean) {
    const { latitude, longitude } = draft;
    const position = { latitude, longitude, ...(altitude !== undefined && { altitude: Math.round(altitude * 10) / 10 }) };
    const reply = await send({ type: "command", assetId: asset.id, action: { command: "move-to", position }, ...(doItNow && { doItNow: true as const }) });
    if (reply.type === "refused") setRefusal(reply.reason);
    else close();
  }
  return (
    <form className="send" ref={form} onSubmit={e => { e.preventDefault(); if (ready) void submit(false); }}
      onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <h2>Move {asset.name} here</h2>
      <dl className="facts">
        <dt>Position</dt><dd>{place(draft)}</dd>
        {start && <><dt>{unfinished.length ? "From last stop" : "Distance"}</dt><dd>{distance(metres(start, draft))} at {degrees(bearing(start, draft))}</dd></>}
        <dt>Ground</dt><dd>{ground === undefined ? "Reading" : meters(ground)}</dd>
        {flies && <>
          <dt><label htmlFor="height">Above ground</label></dt>
          <dd><input id="height" inputMode="numeric" value={height} onChange={e => setHeight(e.target.value.replace(/[^\d.]/g, ""))} /> m</dd>
          <dt>Altitude</dt>
          <dd data-tone={altitude !== undefined && maxAltitude !== undefined && altitude > maxAltitude ? "bad" : undefined}>
            {altitude !== undefined && meters(altitude)}{maxAltitude !== undefined && ` of ${meters(maxAltitude)}`}
          </dd>
        </>}
      </dl>
      {refusal && <p data-tone="bad">{refusal}</p>}
      <footer>
        <button className="primary" disabled={!ready}>{unfinished.length ? "Add to queue" : "Send"}</button>
        {unfinished.length > 0 && <button type="button" disabled={!ready} onClick={() => submit(true)}>Do it now</button>}
        <button type="button" onClick={close}>Cancel</button>
      </footer>
      {unfinished.length > 0 && <p>Do it now cancels {unfinished.length === 1 ? "1 Task" : unfinished.length + " Tasks"}.</p>}
    </form>
  );
}

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { queueFor } from "./commands";
import { desk, useAsset, useMotion, usePicture } from "./core";
import { degrees, distance, meters, place } from "./format";
import { bearing, metres, type Point } from "./geo";
import { legsOf, routeFix } from "./legs";
import type { MapView } from "./map";
import { useUi } from "./ui";
import { submit } from "./work";

/** Keeps an element beside a place on the map while the map moves. */
export function useAnchor(view: MapView, point: Point) {
  const ref = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const { map, covered } = view;
    function put() {
      const box = ref.current!;
      const { x, y } = map.project([point.longitude, point.latitude]);
      const { clientWidth, clientHeight } = map.getContainer(), sides = covered();
      const right = clientWidth - sides.right - 12;
      const left = x + 26 + box.offsetWidth > right ? x - 26 - box.offsetWidth : x + 26;
      const top = Math.min(clientHeight - sides.bottom - box.offsetHeight - 14, Math.max(12, y - 40));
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
  const aircraft = asset.description.type === "quadcopter" || asset.description.type === "fixed-wing";
  const hasFlightHeight = aircraft && fix?.altitude !== undefined;
  const [ground, setGround] = useState<number | "Reading" | "Unavailable">("Reading");
  const [height, setHeight] = useState("100");
  const [sending, setSending] = useState<typeof draft>();
  const [refusal, setRefusal] = useState<string>();
  const form = useAnchor(view, draft);
  useLayoutEffect(() => {
    let current = true;
    setGround("Reading");
    desk.heightAt(draft).catch(() => "Unavailable" as const).then(h => { if (current) setGround(h); });
    return () => { current = false; };
  }, [draft]);
  useEffect(() => form.current?.querySelector<HTMLElement>("input, .primary")?.focus(), []);

  const { count, replace, note } = queueFor(asset, tasks);
  const queue = asset.wantedQueue.map(id => tasks.find(t => t.id === id)!);
  const { legs, end: start } = legsOf(queue, routeFix(asset, fix), asset.running);
  const fromStop = legs.some(leg => leg.to);
  const altitude = hasFlightHeight && typeof ground === "number" ? ground + Number(height) : undefined;
  const { maxAltitude } = asset.description.limits;
  const ready = live && sending !== draft && (!aircraft || typeof ground === "number") && (!hasFlightHeight || Number.isFinite(altitude) && height.trim() !== "");
  const close = () => useUi.setState({ draft: undefined });

  async function move(doItNow: boolean) {
    const { latitude, longitude } = draft;
    const position = { latitude, longitude, ...(altitude !== undefined && { altitude: Math.round(altitude * 10) / 10 }) };
    setSending(draft);
    const reply = await submit({ type: "command", assetId: asset.id, action: { command: "move-to", position }, ...(doItNow && { doItNow: true as const }) });
    if (useUi.getState().draft !== draft) return;
    setSending(undefined);
    if (reply?.type === "refused") setRefusal(reply.reason);
    else close();
  }
  return (
    <form className="send" ref={form} onSubmit={e => { e.preventDefault(); if (ready) void move(false); }}
      onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <h2>Move {asset.name} here</h2>
      <dl className="facts">
        <dt>Position</dt><dd>{place(draft)}</dd>
        {start
          ? <><dt>{fromStop ? "From last stop" : "Distance"}</dt><dd>{distance(metres(start, draft))} at {degrees(bearing(start, draft))}</dd></>
          : <><dt>Start</dt><dd>Unknown</dd></>}
        <dt>Ground</dt><dd>{typeof ground === "number" ? meters(ground) : ground}</dd>
        {hasFlightHeight && <>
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
        <button className="primary" disabled={!ready}>{count ? "Add to queue" : "Send"}</button>
        {count > 0 && <button type="button" disabled={!ready} onClick={() => move(true)}>{replace}</button>}
        <button type="button" onClick={close}>Cancel</button>
      </footer>
      {note && <p>{note}</p>}
    </form>
  );
}

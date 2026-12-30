import { X } from "lucide-react";
import { useEffect } from "react";
import { desk, useEvents, usePicture, type Event } from "./core";
import { describe } from "./describe";
import { span } from "./format";
import { missedDuring, missedIn } from "./missed";
import { shared } from "./moves";
import { taskName } from "./state";
import { useUi, type Notice, type Selected } from "./ui";
import { assetOf } from "./work";

type Said = Omit<Notice, "id">;
const nameOf = (id?: string) => {
  const { assets, gateways } = usePicture.getState();
  return [...assets, ...gateways].find(one => one.id === id)?.name;
};

function noticeFor(event: Event): Said | undefined {
  if (event.type === "management") {
    if (event.outcome.status === "relayed" || event.outcome.status === "succeeded" && event.action.type === "edit") return;
    return { ...describe(event, id => nameOf(id) ?? "", id => id)!, item: { type: "gateway", id: event.gatewayId } };
  }
  if (event.type !== "task") return;
  const id = assetOf(event)!, name = nameOf(id);
  const item: Selected = { type: "asset", id };
  const { taskId, state, reason } = event.update;
  const task = usePicture.getState().tasks.find(t => t.id === taskId);
  if (!name || !task) return;
  const what = taskName(task.action) + " " + taskId;
  if (state === "running" && task.execution.state === "running" && !reason) return { text: name + " started", detail: what, item };
  if (state === "done") return { text: name + " finished", detail: what, item };
  if (state === "failed") return { tone: "bad", text: name + " failed " + what, detail: reason, item };
}

/** Whether a Gateway or an Asset is in contact after this event, if the event says so. */
function contactIn(event: Event): { item: Selected; lost: boolean } | undefined {
  if (event.type === "contact") return { item: { type: "asset", id: event.source }, lost: event.status === "no" };
  if (event.type === "disconnected" && event.session.kind === "gateway") return { item: { type: "gateway", id: event.session.id }, lost: true };
  if (event.type === "connected" && event.actor.kind === "gateway") return { item: { type: "gateway", id: event.actor.id }, lost: false };
}
/** What changed in contact between two points in the feed. Assets behind one Gateway share a notice, and a quick drop says nothing. */
function contactNotices(before: Event[], fresh: Event[]): Said[] {
  const state = new Map<string, boolean>();
  for (const event of before) { const one = contactIn(event); if (one) state.set(one.item.id, one.lost); }
  const now = new Map<string, { item: Selected; lost: boolean }>();
  for (const event of fresh) { const one = contactIn(event); if (one) now.set(one.item.id, one); }
  const { gateways } = usePicture.getState();
  return [true, false].flatMap(lost => {
    const changed = [...now.values()].filter(one => one.lost === lost && (state.get(one.item.id) ?? false) !== lost).map(one => one.item);
    const tone = lost ? "bad" as const : undefined, did = lost ? " lost contact" : " back in contact";
    const said = (item: Selected, detail?: string): Said => ({ tone, text: nameOf(item.id) + (lost ? did : " is" + did), detail, item });
    return gateways.flatMap(({ id, name, assetIds }) => {
      const item: Selected = { type: "gateway", id };
      const own = changed.filter(one => (assetIds as string[]).includes(one.id));
      const count = (assets: number) => assets === 1 ? "1 Asset" : assets + " Assets";
      if (changed.some(one => one.id === id)) return [said(item, lost && assetIds.length ? count(assetIds.length) + " out of reach" : undefined)];
      return own.length > 1 ? [{ tone, text: count(own.length) + (lost ? did : " are" + did), detail: "Through " + name, item }] : own.map(one => said(one));
    });
  });
}

export function Notices() {
  const notices = useUi(u => u.notices);
  useEffect(() => usePicture.subscribe((now, old) => { if (now.run !== old.run) useUi.getState().tell({ text: "A new Run started" }); }), []);
  useEffect(() => {
    const opened = Date.now();
    const { tell } = useUi.getState();
    const isNew = (event: Event) => Date.parse("receivedAt" in event ? event.receivedAt : event.decidedAt) > opened;
    // A lost Gateway takes its Assets along within a second or so. Waiting for them keeps it one notice.
    let from: number | undefined;
    const settle = () => {
      const events = useEvents.getState();
      if (from !== undefined) contactNotices(events.slice(0, from), events.slice(from)).forEach(tell);
      from = undefined;
    };
    let last = desk.outage;
    return useEvents.subscribe((events, old) => {
      if (events.length < old.length) from = undefined; // Another Run.
      const { outage } = desk;
      if (outage && outage !== last && events.length >= outage.through) {
        last = outage;
        const missed = missedDuring(outage, events), count = missedIn(events, missed).length;
        tell({ text: "Core back after " + span(missed.to - missed.from), ...(count ? { detail: count + " missed", missed } : { detail: "Nothing missed" }) });
      }
      for (const [i, event] of events.slice(old.length).entries()) {
        if (!isNew(event) || outage && old.length + i < outage.through) continue; // One notice covers a whole outage.
        const notice = noticeFor(event);
        if (notice) tell(notice);
        if (from === undefined && contactIn(event)) {
          from = old.length + i;
          setTimeout(settle, 1500);
        }
      }
    });
  }, []);
  return (
    <div className="notices" role="status">
      {notices.map(({ id, tone, text, detail, item, missed }) => (
        <div key={id} data-tone={tone}>
          <button onClick={() => {
            const { select, catchUp, dismiss } = useUi.getState();
            if (item) select(item);
            if (!missed) return;
            catchUp(missed);
            dismiss(id);
          }}><b>{text}</b>{detail && <span {...(missed && shared("missed", missed.after))}>{detail}</span>}</button>
          <button className="icon-button" title="Dismiss" onClick={() => useUi.getState().dismiss(id)}><X /></button>
        </div>
      ))}
    </div>
  );
}

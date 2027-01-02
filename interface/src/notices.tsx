import { X } from "lucide-react";
import { useEffect } from "react";
import { desk, useActivity, usePicture, type Event, type Outage } from "./core";
import { describe } from "./describe";
import { span, taskName } from "./format";
import { timeOf } from "./work";
import { shared } from "./moves";
import { useUi, type Notice, type Selected } from "./ui";

const nameOf = (id = "") => desk.asset(id)?.name ?? desk.gateway(id)?.name;
const lineOf = (event: Event) => describe(event, id => nameOf(id) ?? "", id => id);

function noticeFor(event: Event): Notice | undefined {
  if (event.type === "management") {
    if (event.outcome.status === "relayed" || event.outcome.status === "succeeded" && event.action.type === "edit") return;
    return { ...lineOf(event)!, item: { type: "gateway", id: event.gatewayId } };
  }
  if (event.type !== "task") return;
  const id = event.source, name = nameOf(id);
  const item: Selected = { type: "asset", id };
  const { taskId, state, reason } = event.update;
  const task = desk.task(taskId);
  if (!name || !task) return;
  const what = taskName(task);
  if (state === "running" && task.execution.state === "running" && !reason) return { text: name + " started", detail: what, item };
  if (state === "done") return { text: name + " finished", detail: what, item };
  if (state === "failed") return { tone: "bad", text: name + " failed " + what, detail: reason, item };
}

/** Whether a Gateway or an Asset is in contact after this event, if the event says so. */
type Contact = { id: string; lost: boolean };
function contactIn(event: Event): Contact | undefined {
  if (event.type === "contact") return { id: event.source, lost: event.status === "no" };
  if (event.type === "disconnected" && event.session.kind === "gateway") return { id: event.session.id, lost: true };
  if (event.type === "connected" && event.actor.kind === "gateway") return { id: event.actor.id, lost: false };
}

const count = (n: number) => n === 1 ? "1 Asset" : n + " Assets";
const reach = (n: number) => n ? count(n) + " out of reach" : undefined;

/** A Gateway loss covers its Assets. Group individual changes behind the same Gateway. */
function contactNotices(changes: Contact[]): Notice[] {
  const { gateways } = usePicture.getState();
  return [true, false].flatMap(lost => {
    const ids = new Set(changes.filter(one => one.lost === lost).map(one => one.id));
    const tone = lost ? "bad" as const : undefined;
    const did = lost ? " lost contact" : " is back in contact";
    return gateways.flatMap<Notice>(({ id, name, assetIds }) => {
      const item: Selected = { type: "gateway", id };
      if (ids.has(id)) return [{ tone, text: name + did, detail: lost ? reach(assetIds.length) : undefined, item }];
      const own = assetIds.filter(id => ids.has(id));
      if (own.length > 1) return [{ tone, text: count(own.length) + (lost ? did : " are back in contact"), detail: "Through " + name, item }];
      return own.map(id => ({ tone, text: nameOf(id) + did, item: { type: "asset", id } }));
    });
  });
}

type Failure = Pick<Notice, "text" | "detail">;
function lostSince(before: Outage["before"]) {
  const { gateways, assets } = usePicture.getState();
  const covered = new Set([...before.gateways, ...before.assets].filter(r => r.contact.status === "no").map(r => r.id));
  const losses: Failure[] = [];
  for (const record of [...gateways, ...assets]) {
    if (record.contact.status !== "no" || covered.has(record.id)) continue;
    const text = record.name + " lost contact";
    if ("assetIds" in record) {
      losses.push({ text, detail: reach(record.assetIds.length) });
      for (const id of record.assetIds) covered.add(id);
    } else losses.push({ text });
  }
  return losses;
}

function recovery({ events, durationMs }: Outage, losses: Failure[]): Notice {
  const times: number[] = [], missed: Event[] = [], failures: Failure[] = [];
  for (const event of events) {
    // This device's departure and return bound the outage, even when the computer slept.
    if (event.type === "connected" && event.actor.id === desk.session.id ||
        event.type === "disconnected" && event.session.id === desk.session.id) {
      times.push(timeOf(event));
      continue;
    }
    const line = lineOf(event);
    if (!line) continue;
    missed.push(event);
    if (line.tone === "bad" && !contactIn(event)) failures.push(event.type === "task" ? noticeFor(event) ?? line : line);
  }
  failures.push(...losses);
  const to = Math.max(...times), from = Math.min(to - durationMs, ...times);
  const text = "Core back after " + span(to - from);
  const summary = { from, to, events: missed }, detail = missed.length + " missed";
  if (failures.length) return { tone: "bad", text, detail, missed: { ...summary, failures } };
  return missed.length ? { text, detail, missed: summary } : { text, detail: "Nothing missed" };
}

export function Notices() {
  const notices = useUi(u => u.notices);
  useEffect(() => usePicture.subscribe(p => p.run, () => useUi.getState().tell({ text: "A new Run started" })), []);
  useEffect(() => {
    const opened = Date.now();
    const { tell } = useUi.getState();
    const isNew = (event: Event) => Date.parse("receivedAt" in event ? event.receivedAt : event.decidedAt) > opened;
    // A lost Gateway takes its Assets along within a second or so. Waiting for them keeps it one notice.
    const lost = new Set<string>(), pending = new Map<string, Contact>();
    function remember({ id, lost: down }: Contact) {
      if (down) lost.add(id);
      else lost.delete(id);
    }
    function settle() {
      const changed = [...pending.values()].filter(one => lost.has(one.id) !== one.lost);
      changed.forEach(remember);
      pending.clear();
      contactNotices(changed).forEach(tell);
    }
    for (const event of useActivity.getState().events) {
      const contact = contactIn(event);
      if (contact) remember(contact);
    }
    return useActivity.subscribe(({ batch }) => {
      if (!batch) { lost.clear(); pending.clear(); return; }
      for (const event of batch.events) {
        const live = batch.type === "live" && isNew(event);
        const contact = contactIn(event);
        if (contact) {
          if (live && !pending.size) setTimeout(settle, 1500);
          if (live || pending.size) pending.set(contact.id, contact);
          else remember(contact);
        } else if (live) {
          const notice = noticeFor(event);
          if (notice) tell(notice);
        }
      }
      if (batch.type === "outage") {
        // Gateways and Assets need a moment to rejoin after Core restarts.
        const losses = lostSince(batch.before);
        if (!losses.length) tell(recovery(batch, losses));
        else setTimeout(() => {
          if (batch.run === usePicture.getState().run) tell(recovery(batch, lostSince(batch.before)));
        }, 3000);
      }
    });
  }, []);
  return (
    <div className="notices" role="status">
      {notices.map(({ id, tone, text, detail, item, missed }) => (
        <div key={id} data-tone={tone} role={missed?.failures && "alert"}>
          <button onClick={() => {
            const { select, catchUp, dismiss } = useUi.getState();
            if (item) select(item);
            if (!missed) return;
            catchUp(missed);
            dismiss(id);
          }}><b>{text}</b>{detail && <span {...(missed && shared("missed", missed.from))}>{detail}</span>}
            {missed?.failures && <><strong {...shared("missed", missed.from, "failed")}>{missed.failures.length} failed</strong>
              <ul>{missed.failures.slice(0, 4).map(({ text, detail }, i) => <li key={i}><b>{text}</b> {detail}</li>)}{missed.failures.length > 4 && <li>and {missed.failures.length - 4} more</li>}</ul></>}</button>
          <button className="icon-button" title="Dismiss" onClick={() => useUi.getState().dismiss(id)}><X /></button>
        </div>
      ))}
    </div>
  );
}

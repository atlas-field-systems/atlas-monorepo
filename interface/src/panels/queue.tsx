// The Tasks an Asset was given, in the order wanted. Dragging a waiting one changes the order.
import { GripVertical } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { desk, useMotion, usePicture, useTrails, type Asset } from "../core";
import { clock, distance, ordinal } from "../format";
import { metres, type Point } from "../geo";
import { shared, still } from "../moves";
import { endOf, taskName } from "../state";
import { useUi } from "../ui";
import { ask, confirmedQueue, orderOf, useJobs, type Job } from "../work";

function Steps({ job }: { job: Job }) {
  const { acceptedAt, handedOffAt } = job;
  const accepted = `Core accepted the Task at ${clock(acceptedAt)}.`;
  const steps: [string, number?, string?][] = [
    handedOffAt === undefined
      ? ["Accepted", acceptedAt, accepted]
      : ["Handoff", handedOffAt, `${accepted} The Gateway records handoff before sending. Only the Asset can confirm receipt.`],
    ["Queued", job.queuedAt],
    ["Started", job.startedAt],
  ];
  return (
    <ol className="steps" data-handoff={handedOffAt !== undefined}>
      {steps.map(([name, time, title]) => <li key={name} data-done={time !== undefined} title={title}>{name}<time>{time !== undefined && clock(time)}</time></li>)}
    </ol>
  );
}

/** Asks for the order on screen. It stays up until Core answers. */
async function arrange() {
  const { order } = useUi.getState();
  const asset = order && desk.asset(order.assetId);
  if (asset && desk.status() === "live") {
    const wantedQueue = orderOf(asset);
    if (wantedQueue.join() !== asset.wantedQueue.join()) await ask({ type: "reorder", assetId: asset.id, wantedQueue });
  }
  if (useUi.getState().order === order) useUi.setState({ order: undefined });
}

/** A drag that did not end by letting go changes nothing. */
const forget = () => { if (useUi.getState().order?.held) useUi.setState({ order: undefined }); };

/** Lets waiting Tasks be dragged up and down. Every row slides to its place, also when someone else changes the order. */
function useDragging(asset: Asset, waiting: string[], live: boolean) {
  const list = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<{ id: string; top: number; grab: number }>();
  const seen = useRef<Map<string, number>>(undefined); // How far down each row appeared last.
  const rows = () => new Map([...list.current!.children].map(row => [(row as HTMLElement).dataset.task!, row as HTMLElement]));
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    for (const [id, row] of rows()) {
      const top = row.offsetTop, was = seen.current?.get(id), timing = { duration: 200, easing: "cubic-bezier(.2, .8, .2, 1)", composite: "add" } as const;
      row.style.transform = held?.id === id ? `translateY(${held.top - top}px)` : "";
      next.set(id, held?.id === id ? held.top : top);
      if (held?.id === id || !seen.current || still()) continue;
      if (was === undefined) row.animate({ transform: ["translateY(20px)", "none"], opacity: [0, 1] }, { ...timing, composite: "replace" });
      else if (was !== top) row.animate({ transform: [`translateY(${was - top}px)`, "none"] }, timing);
    }
    seen.current = next;
  });
  const over = !!held && (!live || !waiting.includes(held.id)); // Core is gone, or the Task started.
  useLayoutEffect(() => { if (over) { setHeld(undefined); forget(); } }, [over]);
  useEffect(() => forget, []); // Another screen opened.
  const put = (id: string, place: number, held?: boolean) => useUi.setState({ order: { assetId: asset.id, held, ids: waiting.filter(other => other !== id).toSpliced(place, 0, id) } });
  return {
    held: held?.id,
    list: {
      ref: list,
      onPointerMove({ clientY }: PointerEvent) {
        if (!held || over) return;
        const all = rows(), own = all.get(held.id)!, others = waiting.filter(id => id !== held.id).map(id => all.get(id)!);
        const first = all.get(waiting[0])!, last = all.get(waiting.at(-1)!)!;
        const wanted = clientY - list.current!.getBoundingClientRect().top - held.grab;
        const top = Math.max(first.offsetTop, Math.min(last.offsetTop + last.offsetHeight - own.offsetHeight, wanted));
        setHeld({ ...held, top });
        const place = others.filter(row => row.offsetTop + row.offsetHeight / 2 - (row.offsetTop > own.offsetTop ? own.offsetHeight : 0) < top).length;
        if (waiting[place] !== held.id) put(held.id, place, true);
      },
      onPointerCancel() { setHeld(undefined); forget(); }, // The browser took it, to scroll on a touch screen.
      onLostPointerCapture() {
        const { order } = useUi.getState();
        setHeld(undefined);
        if (!order?.held) return;
        useUi.setState({ order: { ...order, held: false } });
        void arrange();
      },
    },
    lift: (id: string) => ({ currentTarget, target, clientY, pointerId, button }: PointerEvent) => {
      if (button || (target as Element).closest(".text-button")) return;
      const { top } = currentTarget.getBoundingClientRect();
      list.current!.setPointerCapture(pointerId);
      setHeld({ id, top: top - list.current!.getBoundingClientRect().top, grab: clientY - top });
    },
    step: (id: string) => (event: KeyboardEvent) => {
      const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0, place = waiting.indexOf(id) + by;
      if (!by) return;
      event.preventDefault();
      if (place < 0 || place >= waiting.length) return;
      put(id, place);
      void arrange();
    },
  };
}

export function Queue({ asset }: { asset: Asset }) {
  const jobs = useJobs(asset.id);
  const tasks = usePicture(p => p.tasks);
  const live = usePicture(p => p.status === "live");
  const fix = useMotion(m => m[asset.id]?.last);
  const trail = useTrails(t => t[asset.id]);
  const moving = useUi(u => u.order?.assetId === asset.id && u.order);
  const wanted = orderOf(asset), confirmed = confirmedQueue(asset);
  const waiting = wanted.filter(id => id !== asset.running?.taskId);
  const { held, list, lift, step } = useDragging(asset, waiting, live);
  const queue = wanted.map(id => tasks.find(t => t.id === id)).filter(t => t !== undefined);
  const cancelling = tasks.filter(t => t.assetId === asset.id && t.execution.cancelRequested && !wanted.includes(t.id));
  let from: Point | undefined = fix;
  return (
    <section>
      <div className="queue-head">
        <h3 {...shared("asset", asset.id, "Queue")}>Queue</h3>
        {asset.staleWork?.queues && <span data-tone="warn">Stale</span>}
        {!moving && desk.queueDiffers(asset.id) && <span data-tone="warn">Awaiting Asset</span>}
      </div>
      {!queue.length && !cancelling.length && <p className="quiet-line">Empty</p>}
      <div className="queue" data-held={!!held} {...list}>
        {[...queue, ...cancelling].map((task, i) => {
          const { id, action, execution } = task;
          const target = endOf(action, trail);
          const gap = from && target ? metres(from, target) : undefined;
          from = target ?? from;
          const job = jobs.find(j => j.id === id), name = taskName(action);
          const place = confirmed.indexOf(id), mine = wanted.includes(id);
          const movable = live && waiting.length > 1 && waiting.includes(id) && !execution.cancelRequested;
          return (
            <div className="task" key={id} data-task={id} data-movable={movable} data-held={held === id} {...shared("task", id)} onPointerDown={movable ? lift(id) : undefined}>
              {movable && <button className="grip" title="Drag to reorder" aria-label={`Reorder ${name} ${id}`} onKeyDown={step(id)}><GripVertical /></button>}
              <i data-confirmed={mine ? place === i : place >= 0}>{i + 1}</i>
              <b>{name}{asset.staleWork?.taskIds.includes(id) && <span data-tone="warn"> · Stale</span>}</b>
              <span>{gap !== undefined && distance(gap)}</span>
              {!moving && mine && place >= 0 && place !== i && <span className="still" title={`${asset.name} has not confirmed the new order`}>Still {ordinal(place + 1)}</span>}
              {execution.cancelRequested
                ? <span className="end" data-tone="warn">Cancel requested</span>
                : <button className="text-button end" disabled={!live} onClick={() => ask({ type: "cancel", taskId: task.id })}>Cancel</button>}
              {job && <Steps job={job} />}
            </div>
          );
        })}
      </div>
    </section>
  );
}

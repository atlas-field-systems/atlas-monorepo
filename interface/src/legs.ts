import type { Asset, Event, Fix, Task } from "./core";
import type { Point } from "./geo";

/** Until activity catches up, a failed or cancelled Task might have run. */
function endedWhileWaiting(task: Task, events: Event[]) {
  const confirmedBy = task.cancellation?.confirmedBy;
  if (confirmedBy && confirmedBy !== task.assetId) return true;
  let ended = false;
  for (const event of events) {
    if (event.type !== "task" || event.update.taskId !== task.id) continue;
    if (event.update.state === "running") return false;
    ended = true;
  }
  return ended;
}

/** A Position from before the return cannot locate the Asset at home. */
export function routeFix({ id, running, wantedQueue }: Asset, tasks: Task[], fix?: Fix, events: Event[] = []) {
  if (!fix) return;
  let unresolved: { id: string; started: string } | undefined;
  for (const task of tasks) {
    if (task.assetId !== id || task.action.command !== "return-home") continue;
    const { state, eventTime } = task.execution;
    if (state === "pending" || state === "queued") continue;
    if (state === "running") {
      if (running?.taskId !== task.id && (!unresolved || eventTime > unresolved.started)) unresolved = { id: task.id, started: eventTime };
    } else if (Date.parse(eventTime) > fix.time && (state === "done" || !endedWhileWaiting(task, events))) return;
  }
  if (!unresolved) return fix;
  if (running) return Date.parse(running.eventTime) <= fix.time ? fix : undefined;

  // The next Task can finish before either the return outcome or the queue report arrives.
  const { started } = unresolved;
  let displaced = !wantedQueue.includes(unresolved.id);
  for (const task of tasks) {
    if (task.assetId !== id) continue;
    const { state, eventTime } = task.execution;
    if (state === "pending" || state === "queued" || eventTime < started) continue;
    if ((state === "failed" || state === "cancelled") && endedWhileWaiting(task, events)) continue;
    if (Date.parse(eventTime) > fix.time) return;
    if (state === "done" && eventTime > started) displaced = true;
  }
  if (displaced) return fix;
  // Core retains the omitted row for cancellation. Only a Position at or after the omission can start a route.
  if (events.some(e => e.type === "queue" && e.source === id && e.queue.effectiveAt > started &&
    Date.parse(e.queue.effectiveAt) <= fix.time && !e.queue.taskIds.includes(unresolved.id))) return fix;
}

/** Only the Asset knows home. After Return home, the next Move has a destination but no known starting point. */
export function legsOf(tasks: Task[], start?: Point, running?: Asset["running"]) {
  let end = start;
  const legs = tasks.map(task => {
    const { action } = task;
    const from = end;
    const to = action.command === "move-to" ? action.position : undefined;
    if (action.command === "return-home" && (task.execution.state !== "running" || running?.taskId === task.id)) end = undefined;
    else if (to) end = to;
    return { task, from, to };
  });
  return { legs, end };
}

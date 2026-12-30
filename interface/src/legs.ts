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
  let awaitingOutcome = false;
  for (const task of tasks) {
    if (task.assetId !== id || task.action.command !== "return-home") continue;
    const { state, eventTime } = task.execution;
    if (state === "done" && Date.parse(eventTime) > fix.time) return;
    if (state !== "running" || running?.taskId === task.id) continue;
    awaitingOutcome = true;
    // Core can keep an omitted return in the wanted queue for cancellation. Wait for a Position after the omission.
    if (!running && wantedQueue.includes(task.id) && !events.some(e =>
      e.type === "queue" && e.source === id && e.queue.effectiveAt > eventTime &&
      Date.parse(e.queue.effectiveAt) <= fix.time && !e.queue.taskIds.includes(task.id)
    )) return;
  }
  if (!awaitingOutcome) return fix;
  if (running) return Date.parse(running.eventTime) <= fix.time ? fix : undefined;

  // While the return outcome is missing, use the last Task that actually ran.
  for (const task of tasks) {
    if (task.assetId !== id) continue;
    const { state, eventTime } = task.execution;
    if (state === "pending" || state === "queued" || Date.parse(eventTime) <= fix.time) continue;
    if (state === "running" || state === "done" || !endedWhileWaiting(task, events)) return;
  }
  return fix;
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

import type { Asset, Event, Fix, Task } from "./core";
import type { Point } from "./geo";

/** The Asset can stop executing a Task well before its outcome arrives. */
function wasDisplaced(events: Event[], assetId: string, taskId: string, started: string, time: number) {
  return events.some(event => {
    if (event.source !== assetId) return false;
    if (event.type === "queue") {
      const { effectiveAt, taskIds } = event.queue;
      return effectiveAt > started && Date.parse(effectiveAt) <= time && !taskIds.includes(taskId);
    }
    if (event.type !== "task" || event.update.taskId === taskId) return false;
    const { state, eventTime } = event.update;
    return (state === "running" || state === "done") && eventTime > started && Date.parse(eventTime) <= time;
  });
}

/** A failure or cancellation can refer to work that never ran, or to a Task the Asset already left behind. */
function mayHaveRunSince(task: Task, events: Event[], time: number, catchingUp: boolean) {
  const confirmedBy = task.cancellation?.confirmedBy;
  if (confirmedBy && confirmedBy !== task.assetId) return false;
  let ended = false;
  for (const event of events) {
    if (event.type !== "task" || event.update.taskId !== task.id) continue;
    if (event.update.state === "running") return !wasDisplaced(events, task.assetId, task.id, event.update.eventTime, time);
    ended = true;
  }
  // A missing start only rules out movement once both the Asset and activity feed have caught up.
  return catchingUp || !ended;
}

/** A Position from before the return cannot locate the Asset at home. */
export function routeFix({ id, running, wantedQueue, catchingUp }: Asset, tasks: Task[], fix?: Fix, events: Event[] = []) {
  if (!fix) return;
  // An older Task's outcome cannot invalidate a Position measured during the current Task.
  if (running && Date.parse(running.eventTime) <= fix.time) return fix;
  let unresolved: { id: string; started: string } | undefined;
  for (const task of tasks) {
    if (task.assetId !== id || task.action.command !== "return-home") continue;
    const { state, eventTime } = task.execution;
    if (state === "pending" || state === "queued") continue;
    if (state === "running") {
      if (running?.taskId !== task.id && (!unresolved || eventTime > unresolved.started)) unresolved = { id: task.id, started: eventTime };
    } else if (Date.parse(eventTime) > fix.time && (state === "done" || mayHaveRunSince(task, events, fix.time, catchingUp))) return;
  }
  if (!unresolved) return fix;
  const { started } = unresolved;
  if (running) {
    // The same Move can resume after a return. Only a running report since that return locates the Move.
    if (fix.duringTask?.taskId === running.taskId && fix.duringTask.eventTime > started) return fix;
    // Core applies simultaneous Task reports in receipt order. Wait for both before resolving a tie.
    const returnIndex = events.findLastIndex(e => e.type === "task" && e.update.taskId === unresolved.id &&
      e.update.state === "running" && e.update.eventTime === started);
    if (events.some((e, index) => e.type === "task" && e.update.taskId === running.taskId && e.update.state === "running" &&
      Date.parse(e.update.eventTime) <= fix.time && (e.update.eventTime > started ||
        (e.update.eventTime === started && returnIndex >= 0 && index > returnIndex)))) return fix;
    return;
  }

  // The next Task can finish before either the return outcome or the queue report arrives.
  let displaced = !wantedQueue.includes(unresolved.id);
  for (const task of tasks) {
    if (task.assetId !== id) continue;
    const { state, eventTime } = task.execution;
    if (state === "pending" || state === "queued" || eventTime < started) continue;
    if (Date.parse(eventTime) > fix.time) {
      if (state === "running" || state === "done" || mayHaveRunSince(task, events, fix.time, catchingUp)) return;
    } else if (state === "done" && eventTime > started) displaced = true;
  }
  if (displaced) return fix;
  // Core retains the omitted row for cancellation. Only a Position at or after the omission can start a route.
  if (wasDisplaced(events, id, unresolved.id, started, fix.time)) return fix;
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

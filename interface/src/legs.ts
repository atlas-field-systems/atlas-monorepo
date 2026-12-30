import type { Asset, Fix, Task } from "./core";
import type { Point } from "./geo";

/** A Position from before the return cannot locate the Asset at home. */
export function routeFix({ id, running }: Asset, tasks: Task[], fix?: Fix) {
  if (!fix) return;
  let awaitingOutcome = false;
  for (const task of tasks) {
    if (task.assetId !== id || task.action.command !== "return-home") continue;
    const { state, eventTime } = task.execution;
    if (state === "done" && Date.parse(eventTime) > fix.time) return;
    if (state === "running" && running?.taskId !== task.id) awaitingOutcome = true;
  }
  // Another Task can start and even finish before the Return home outcome arrives.
  if (awaitingOutcome && tasks.some(({ assetId, execution }) =>
    assetId === id && (execution.state === "running" || execution.state === "done") && Date.parse(execution.eventTime) > fix.time
  )) return;
  return fix;
}

/** Only the Asset knows home. After Return home, the next Move has a destination but no known starting point. */
export function legsOf(tasks: Task[], start?: Point) {
  let end = start;
  const legs = tasks.map(task => {
    const { action } = task;
    const from = end;
    const to = action.command === "move-to" ? action.position : undefined;
    if (action.command === "return-home") end = undefined;
    else if (to) end = to;
    return { task, from, to };
  });
  return { legs, end };
}

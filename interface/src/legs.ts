import type { Asset, Fix, Task } from "./core";
import type { Point } from "./geo";

/** The next Task can start before the outcome of Return home arrives. Either report can put the last Position out of date. */
export function routeFix({ id, running }: Asset, tasks: Task[], fix?: Fix) {
  if (!fix) return;
  for (const task of tasks) {
    if (task.assetId !== id || task.action.command !== "return-home") continue;
    const { state, eventTime } = task.execution;
    if (state === "done" && Date.parse(eventTime) > fix.time) return;
    if (state === "running" && running && running.taskId !== task.id && Date.parse(running.eventTime) > fix.time) return;
  }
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

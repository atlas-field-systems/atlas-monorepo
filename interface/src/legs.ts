import type { Fix, Task } from "./core";
import type { Point } from "./geo";

/** A completed Return home can leave the queue before the Asset reports its new Position. */
export function routeFix(assetId: string, tasks: Task[], fix?: Fix) {
  if (fix && tasks.some(t => t.assetId === assetId && t.action.command === "return-home"
    && t.execution.state === "done" && Date.parse(t.execution.eventTime) > fix.time)) return undefined;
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

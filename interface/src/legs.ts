import type { Asset, Fix, Task } from "./core";
import type { Point } from "./geo";

export function routeFix(asset: Asset, fix?: Fix) {
  if (fix && asset.routeOriginSince && fix.time < Date.parse(asset.routeOriginSince)) return;
  return fix;
}

/** Only the Asset knows home. After Return home, the next Move has a destination but no known starting point. */
export function legsOf(asset: Asset, tasks: Task[], fix: Fix | undefined, marker: Point | undefined = fix) {
  const start = routeFix(asset, fix) && marker;
  let end = start;
  const legs = tasks.map(task => {
    const { action } = task;
    const from = end;
    const to = action.command === "move-to" ? action.position : undefined;
    if (action.command === "return-home" && (task.execution.state !== "running" || asset.running?.taskId === task.id)) end = undefined;
    else if (to) end = to;
    return { task, from, to };
  });
  return { start, legs, end };
}

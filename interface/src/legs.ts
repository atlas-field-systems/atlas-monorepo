import type { Task } from "./core";
import type { Point } from "./geo";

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

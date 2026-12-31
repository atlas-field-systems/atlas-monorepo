import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Assignment, Report, Work } from "@atlas-field-systems/gateway/sdk";
import { isTaskUpdate, type Position, type TaskId, type TaskUpdate } from "@atlas-field-systems/protocol";
import type { AtRover, Rover, RoverAction } from "../model.ts";

const now = () => new Date().toISOString();

function approach(from: Position, target: Position, steps: number): Position {
  if (steps === 1) return target;
  return {
    ...from,
    latitude: from.latitude + (target.latitude - from.latitude) / steps,
    longitude: from.longitude + (target.longitude - from.longitude) / steps,
  };
}

export function createRover(
  { key, route, mode }: Rover,
  assignment: Assignment,
  publish: (state: AtRover, report?: Report) => void,
) {
  let state: AtRover = { key, assignment, enabled: true, position: route[0], queue: [], latest: [] };
  let paused: boolean | undefined;
  let running: Work["tasks"][number] | undefined;
  let waypoint = 1;
  let patrolSteps = 10;
  let taskSteps = 0;

  function reassign(assignment: Assignment) {
    running = undefined;
    paused = undefined;
    state = { key, assignment, enabled: true, position: state.position, queue: [], latest: [] };
    publish(state);
  }

  function measure(position = state.position) {
    state = { ...state, position };
    publish(state, {
      reportId: randomUUID(),
      measurement: { report: "position", measuredAt: now(), position },
    });
  }

  function reportQueue() {
    publish(state, {
      reportId: randomUUID(),
      queue: { taskIds: state.queue, effectiveAt: now() },
    });
  }

  function update(update: TaskUpdate) {
    const { taskId } = update;
    if (update.state !== "running") {
      if (running?.id === taskId) running = undefined;
      state = { ...state, queue: state.queue.filter(id => id !== taskId) };
    }
    state = { ...state, latest: [...state.latest.filter(item => item.taskId !== taskId), update] };
    publish(state, { reportId: randomUUID(), update });
  }

  function finished(id: TaskId) {
    return state.latest.some(item => item.taskId === id && item.state !== "running");
  }

  function requested(work: Work) {
    return work.tasks.map(task => task.id);
  }

  function confirm(order: TaskId[]) {
    // A reorder can cross our start report. Only the waiting order changes.
    const queue = order.filter(id => id !== running?.id && !finished(id));
    if (running) queue.unshift(running.id);
    state = { ...state, queue };
    reportQueue();
  }

  function receive(work: Work) {
    state = { ...state, received: work };
    let cancelled = false;
    for (const taskId of work.cancellations) {
      if (finished(taskId)) continue;
      update({ taskId, state: "cancelled", eventTime: now() });
      cancelled = true;
    }
    const value = work.requestedSettings.pause;
    if (value !== undefined && value !== paused) {
      paused = value;
      publish(state, {
        reportId: randomUUID(),
        measurement: { report: "setting", setting: "pause", value, measuredAt: now() },
      });
    }
    if (mode === "auto") confirm(requested(work));
    else if (cancelled) reportQueue();
    else publish(state);
  }

  function step(action: RoverAction): string | undefined {
    if (action.rover !== key) return "Action belongs to a different rover";
    switch (action.kind) {
      case "mode":
        mode = action.mode;
        if (mode === "auto" && state.received) confirm(requested(state.received));
        return;
      case "move":
        if (paused) return "Rover is paused";
        measure(action.position);
        return;
      case "confirm":
        if (!state.received || !isDeepStrictEqual(action.order, requested(state.received))) {
          return "Requested queue has changed";
        }
        confirm(action.order);
        return;
      case "start": {
        if (paused) return "Rover is paused";
        if (running) return "A Task is already running";
        const task = state.received?.tasks.find(task => task.id === action.task);
        if (!task || state.queue[0] !== task.id) return "Start the first Task in the confirmed queue";
        running = task;
        taskSteps = 3;
        update({ taskId: task.id, state: "running", eventTime: now() });
        return;
      }
      case "finish":
      case "fail": {
        if (running?.id !== action.task) return "Task is not running";
        if (paused && action.kind === "finish") return "Rover is paused";
        const taskId = action.task;
        const eventTime = now();
        const outcome: TaskUpdate = action.kind === "fail"
          ? { taskId, eventTime, state: "failed", reason: action.reason }
          : { taskId, eventTime, state: "done" };
        if (!isTaskUpdate(outcome)) return "Supply a valid failure reason";
        update(outcome);
        reportQueue();
        return;
      }
    }
  }

  function tick() {
    if (paused) return measure();
    if (mode === "auto" && state.queue.length) {
      if (!running) step({ kind: "start", rover: key, task: state.queue[0] });
      if (!running) return;
      const { action, id } = running;
      const target = action.command === "move-to" ? { ...state.position, ...action.position } : route[0];
      measure(approach(state.position, target, taskSteps));
      if (--taskSteps === 0) step({ kind: "finish", rover: key, task: id });
      return;
    }
    if (route.length === 1) return measure();
    measure(approach(state.position, route[waypoint], patrolSteps));
    if (--patrolSteps === 0) {
      waypoint = (waypoint + 1) % route.length;
      patrolSteps = 10;
    }
  }

  return { reassign, receive, step, tick, measure };
}

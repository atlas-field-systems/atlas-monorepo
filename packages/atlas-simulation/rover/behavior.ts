import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AssetEnd, Assignment, Report, Work } from "@atlas-field-systems/gateway/sdk";
import { isTaskUpdate, type Position, type Report as Measurement, type TaskId, type TaskUpdate } from "@atlas-field-systems/protocol";
import { flightState, sighting, type RoverStart } from "./devices.ts";
import { resetWork, type AtRover, type DeviceAction } from "../model.ts";

type Task = Work["tasks"][number];

const now = () => new Date().toISOString();

function wrapLongitude(degrees: number) {
  if (degrees > 180) return degrees - 360;
  if (degrees < -180) return degrees + 360;
  return degrees;
}

function approach(from: Position, target: Position, steps: number): Position {
  if (steps === 1) return target;
  const delta = wrapLongitude(target.longitude - from.longitude);
  return {
    ...from,
    ...(target.altitude !== undefined && from.altitude !== undefined && {
      altitude: from.altitude + (target.altitude - from.altitude) / steps,
    }),
    latitude: from.latitude + (target.latitude - from.latitude) / steps,
    longitude: wrapLongitude(from.longitude + delta / steps),
  };
}

export function createRover(
  rover: RoverStart,
  link: Pick<AssetEnd, "assignment" | "availability" | "nextThread"> & Partial<Pick<AssetEnd, "switched">>,
  publish: (state: AtRover, report?: Report) => void,
  held?: (position: Position) => void,
) {
  const { key, route, type, position = route[0] } = rover;
  let mode = rover.mode;
  let state: AtRover = {
    key,
    assignment: link.assignment,
    enabled: true,
    position,
    airborne: flightState(rover, position)?.airborne,
    queue: [],
    latest: [],
  };
  let ground = route[0].altitude;
  let reportReadings = false;
  let paused: boolean | undefined;
  let running: { id: TaskId; steps: number; destination: () => Position } | undefined;
  const once = rover.patrol === "once";
  let waypoint = once && link.switched ? route.length : 1;
  let patrolSteps = 10;

  function reassign(assignment: Assignment | undefined) {
    if (once) waypoint = route.length;
    running = undefined;
    paused = undefined;
    reportReadings = !!assignment;
    state = resetWork(state, assignment);
    publish(state);
  }

  function report(measurement: Measurement): undefined {
    publish(state, { reportId: randomUUID(), measurement });
  }

  function measure(position = state.position, measuredAt = now()) {
    if (position.latitude === route[0].latitude && position.longitude === route[0].longitude)
      ground = route[0].altitude;
    const flight = flightState(rover, position, ground);
    if (flight && flight.airborne !== state.airborne) link.availability(flight.availableCommands);
    state = { ...state, position, airborne: flight?.airborne };
    report({ report: "position", measuredAt, position });
  }

  function terrain(point: Position, height: number) {
    if (point.latitude !== state.position.latitude || point.longitude !== state.position.longitude) return;
    ground = height;
    measure();
  }

  function reportQueue() {
    publish(state, { reportId: randomUUID(), queue: { taskIds: state.queue, effectiveAt: now() } });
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
    const queue = order.filter(id => id !== running?.id && !finished(id));
    if (running) queue.unshift(running.id);
    state = { ...state, queue };
    reportQueue();
  }

  function cancel(work: Work) {
    let cancelled = false;
    for (const taskId of work.cancellations) {
      if (finished(taskId)) continue;
      update({ taskId, state: "cancelled", eventTime: now() });
      cancelled = true;
    }
    return cancelled;
  }

  function applySetting(work: Work) {
    const value = work.requestedSettings.pause;
    if (value !== undefined && value !== paused) {
      paused = value;
      report({ report: "setting", setting: "pause", value, measuredAt: now() });
    }
  }

  function receive(work: Work) {
    if (!state.assignment) return;
    state = { ...state, received: work };
    if (rover.explicit) return publish(state);
    const cancelled = cancel(work);
    // Standalone Scout logs queue confirmation before reporting a changed setting.
    if (!once) applySetting(work);
    if (mode === "auto") {
      confirm(requested(work));
      if (once && state.queue.length) waypoint = route.length;
      if (once) applySetting(work);
      return;
    }
    if (cancelled) reportQueue();
    else publish(state);
  }

  // Return home keeps the departure clearance. Land and takeoff use the latest local terrain.
  function destination({ action }: Task): () => Position {
    switch (action.command) {
      case "move-to": return () => ({ ...state.position, ...action.position });
      case "takeoff": return () => ({ ...state.position, altitude: action.altitude ?? ground! + 60 });
      case "land": return () => ({ ...state.position, altitude: ground });
      case "return-home": {
        const home = route[0];
        if (type !== "quadcopter") return () => home;
        const height = state.position.altitude!;
        const altitude = height > home.altitude! ? height : home.altitude! + Math.max(0, height - ground!);
        return () => ({ ...home, altitude });
      }
    }
  }

  function step(action: DeviceAction): string | undefined {
    if (action.rover !== key) return "Action belongs to a different rover";
    switch (action.kind) {
      case "fix":
        measure(action.position, action.measuredAt);
        return;
      case "availability":
        link.availability(action.commands);
        return;
      case "report":
        publish(state, action.packet);
        return;
      case "apply":
      case "cancel":
        if (!state.received) return "No work received";
        if (action.kind === "apply") applySetting(state.received);
        else {
          cancel(state.received);
          confirm(requested(state.received));
        }
        return;
      case "battery":
        state = { ...state, battery: action.percentage };
        return report({ report: "battery", percentage: action.percentage, measuredAt: now() });
      case "tilt":
        if (type !== "sensor") return "Select a sensor";
        state = { ...state, elevation: action.elevation };
        return report({
          report: "camera", measuredAt: now(), orientation: { bearing: 90, elevation: action.elevation },
          horizontalFov: 60, verticalFov: 30,
        });
      case "observe": {
        if (type !== "sensor") return "Select a sensor";
        const measurement = sighting(state, action.sensor, action.confidence, link);
        if (!measurement) return "Invalid sighting";
        if (action.sensor === "radar") state = { ...state, radarThread: measurement.thread };
        return report(measurement);
      }
      case "mode":
        mode = action.mode;
        if (mode === "auto" && state.received) confirm(requested(state.received));
        return;
      case "move":
        if (paused) return "Rover is paused";
        measure({ ...state.position, ...action.position });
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
        if (task.action.command === "takeoff" && task.action.altitude !== undefined && task.action.altitude <= ground!) {
          update({ taskId: task.id, state: "failed", eventTime: now(), reason: "Takeoff altitude must be above ground" });
          reportQueue();
          return;
        }
        if (once && task.action.command === "move-to" && task.action.position.altitude !== undefined) {
          update({ taskId: task.id, state: "failed", reason: "Ground rover cannot set altitude", eventTime: now() });
          reportQueue();
          return;
        }
        running = { id: task.id, steps: once ? 2 : 3, destination: destination(task) };
        update({ taskId: task.id, state: "running", eventTime: now() });
        return;
      }
      case "finish":
      case "fail": {
        // An explicit completion may arrive without a preceding start report.
        if (!running && rover.explicit && action.kind === "finish" && state.queue[0] === action.task) {
          const task = state.received?.tasks.find(task => task.id === action.task);
          if (task) running = { id: task.id, steps: 1, destination: destination(task) };
        }
        if (running?.id !== action.task) return "Task is not running";
        if (action.kind === "finish") {
          if (paused) return "Rover is paused";
          if (running.steps) measure(running.destination());
        }
        const taskId = action.task;
        const eventTime = now();
        const outcome: TaskUpdate = action.kind === "fail"
          ? { taskId, eventTime, state: "failed", reason: action.reason }
          : { taskId, eventTime, state: "done" };
        if (!isTaskUpdate(outcome)) return "Supply a valid failure reason";
        update(outcome);
        reportQueue();
      }
    }
  }

  function tick() {
    // The new IP assignment discards reports queued under the previous registration.
    if (reportReadings) {
      reportReadings = false;
      if (state.battery !== undefined) step({ kind: "battery", rover: key, percentage: state.battery });
      if (state.elevation !== undefined) step({ kind: "tilt", rover: key, elevation: state.elevation });
    }
    if (paused) return held ? held(state.position) : measure();
    const task = state.queue[0];
    if (mode === "auto" && !running && task) step({ kind: "start", rover: key, task });
    if (running) {
      const { id, steps, destination } = running;
      if (steps) {
        const target = destination();
        measure(once && steps === 2 ? {
          latitude: (state.position.latitude + target.latitude) / 2,
          longitude: (state.position.longitude + target.longitude) / 2,
        } : approach(state.position, target, steps));
        running.steps--;
        if (once && running.steps === 1)
          update({ taskId: id, state: "running", reason: "Halfway", eventTime: now() });
      } else measure();
      if (!running.steps && mode === "auto") step({ kind: "finish", rover: key, task: id });
      return;
    }
    if (once) {
      if (waypoint < route.length) measure(route[waypoint++]);
      return;
    }
    if (route.length === 1) return measure();
    measure(approach(state.position, route[waypoint]!, patrolSteps));
    if (--patrolSteps === 0) {
      waypoint = (waypoint + 1) % route.length;
      patrolSteps = 10;
    }
  }

  return { state: () => state, reassign, receive, step, tick, measure, terrain };
}

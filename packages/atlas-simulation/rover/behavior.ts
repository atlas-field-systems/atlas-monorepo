import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AssetEnd, Assignment, Report, Work } from "@atlas-field-systems/gateway/sdk";
import { isTaskUpdate, type Position, type TaskId, type TaskUpdate } from "@atlas-field-systems/protocol";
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
  let returnAltitude: number | undefined;
  let paused: boolean | undefined;
  let running: Task | undefined;
  const once = rover.patrol === "once";
  let waypoint = once && link.switched ? route.length : 1;
  let patrolSteps = 10;
  let taskSteps = 0;

  function reassign(assignment: Assignment | undefined) {
    if (once) waypoint = route.length;
    running = undefined;
    paused = undefined;
    reportReadings = !!assignment;
    state = resetWork(state, assignment);
    publish(state);
  }

  function measure(position = state.position, measuredAt = now()) {
    if (position.latitude === route[0].latitude && position.longitude === route[0].longitude)
      ground = route[0].altitude;
    const flight = flightState(rover, position, ground);
    if (flight && flight.airborne !== state.airborne) link.availability(flight.availableCommands);
    state = { ...state, position, airborne: flight?.airborne };
    publish(state, {
      reportId: randomUUID(),
      measurement: { report: "position", measuredAt, position },
    });
  }

  function terrain(point: Position, height: number) {
    if (point.latitude !== state.position.latitude || point.longitude !== state.position.longitude) return;
    ground = height;
    measure();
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
      publish(state, {
        reportId: randomUUID(),
        measurement: { report: "setting", setting: "pause", value, measuredAt: now() },
      });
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

  function destination({ action }: Task): Position {
    const here = state.position;
    switch (action.command) {
      case "move-to": return { ...here, ...action.position };
      case "return-home": return type === "quadcopter" ? { ...route[0], altitude: returnAltitude } : route[0];
      case "takeoff": return { ...here, altitude: action.altitude ?? ground! + 60 };
      case "land": return { ...here, altitude: ground };
    }
  }

  function step(action: DeviceAction): string | undefined {
    if (action.rover !== key) return "Action belongs to a different rover";
    switch (action.kind) {
      case "fix":
        return void measure(action.position, action.measuredAt);
      case "availability":
        return void link.availability(action.commands);
      case "report":
        return void publish(state, action.packet);
      case "apply":
      case "cancel":
        if (!state.received) return "No work received";
        if (action.kind === "apply") return void applySetting(state.received);
        cancel(state.received);
        return void confirm(requested(state.received));
      case "battery":
        state = { ...state, battery: action.percentage };
        publish(state, { reportId: randomUUID(), measurement: {
          report: "battery", percentage: action.percentage, measuredAt: now(),
        } });
        return;
      case "tilt":
        if (type !== "sensor") return "Select a sensor";
        state = { ...state, elevation: action.elevation };
        publish(state, { reportId: randomUUID(), measurement: {
          report: "camera", measuredAt: now(), orientation: { bearing: 90, elevation: action.elevation },
          horizontalFov: 60, verticalFov: 30,
        } });
        return;
      case "observe": {
        if (type !== "sensor") return "Select a sensor";
        const measurement = sighting(state, action.sensor, action.confidence, link);
        if (!measurement) return "Invalid sighting";
        if (action.sensor === "radar") state = { ...state, radarThread: measurement.thread };
        publish(state, { reportId: randomUUID(), measurement });
        return;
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
        if (type === "quadcopter" && task.action.command === "return-home") {
          const altitude = state.position.altitude!;
          const home = route[0].altitude!;
          returnAltitude = altitude > home ? altitude : home + Math.max(0, altitude - ground!);
        }
        if (once && task.action.command === "move-to" && task.action.position.altitude !== undefined) {
          update({ taskId: task.id, state: "failed", reason: "Ground rover cannot set altitude", eventTime: now() });
          reportQueue();
          return;
        }
        running = task;
        taskSteps = once ? 2 : 3;
        update({ taskId: task.id, state: "running", eventTime: now() });
        return;
      }
      case "finish":
      case "fail": {
        // An explicit completion may arrive without a preceding start report.
        if (!running && rover.explicit && action.kind === "finish" && state.queue[0] === action.task) {
          running = state.received?.tasks.find(task => task.id === action.task);
          taskSteps = 1;
        }
        if (running?.id !== action.task) return "Task is not running";
        if (action.kind === "finish") {
          if (paused) return "Rover is paused";
          if (taskSteps > 0) measure(destination(running));
        }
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
    // The new IP assignment discards reports queued under the previous registration.
    if (reportReadings) {
      reportReadings = false;
      if (state.battery !== undefined) step({ kind: "battery", rover: key, percentage: state.battery });
      if (state.elevation !== undefined) step({ kind: "tilt", rover: key, elevation: state.elevation });
    }
    if (paused) return held ? held(state.position) : measure();
    if (mode === "auto" && !running && state.queue.length)
      step({ kind: "start", rover: key, task: state.queue[0] });
    if (running) {
      const { id } = running;
      if (taskSteps > 0) {
        const target = destination(running);
        measure(once && taskSteps === 2 ? {
          latitude: (state.position.latitude + target.latitude) / 2,
          longitude: (state.position.longitude + target.longitude) / 2,
        } : approach(state.position, target, taskSteps));
        taskSteps--;
        if (once && taskSteps === 1)
          update({ taskId: id, state: "running", reason: "Halfway", eventTime: now() });
      } else measure();
      if (!taskSteps && mode === "auto") step({ kind: "finish", rover: key, task: id });
      return;
    }
    if (once) {
      if (waypoint < route.length) measure(route[waypoint++]);
      return;
    }
    if (route.length === 1) return measure();
    measure(approach(state.position, route[waypoint], patrolSteps));
    if (--patrolSteps === 0) {
      waypoint = (waypoint + 1) % route.length;
      patrolSteps = 10;
    }
  }

  return { state: () => state, reassign, receive, step, tick, measure, terrain };
}

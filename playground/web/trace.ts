import type { Action, Frame, Link, Rover } from "../model.ts";
import { coords, element, taskName, time } from "./network.ts";

type Focus = { gateway: string; rovers: Rover[] };

export function trace(frame: Frame, focus: Focus | undefined, reports: boolean) {
  const rows = document.createDocumentFragment();
  const rover = (key: string) => frame.setup.rovers.find(r => r.key === key)?.name ?? key;
  const gateway = (key: string) => frame.setup.gateways.find(g => g.key === key)?.name ?? key;
  const link = (l: Link) => l.kind === "field" ? rover(l.rover) + " Fieldlink" : gateway(l.gateway) + " DataLink";
  const selected = (key: string) => !focus || focus.gateway === key || focus.rovers.some(r => r.key === key);
  const assignments = frame.rovers.filter(r => selected(r.key)).map(r => r.assignment?.assetId);
  const senders = new Map<string, string>();
  for (const { item } of frame.recent) {
    if (item.source === "rover") senders.set(item.reportId, item.key);
  }

  const tasks = frame.core.picture.tasks ?? [];
  function task(id: string) {
    return taskName(id, tasks.find(t => t.id === id)?.action.command);
  }

  function describe(a: Action) {
    switch (a.kind) {
      case "patrol": return a.connected ? "Connect Patrol" : "Disconnect Patrol";
      case "recall": return "Patrol requested Return home for " + rover(a.rover);
      case "battery": return rover(a.rover) + " battery " + a.percentage + "%";
      case "tilt": return rover(a.rover) + " camera elevation " + a.elevation + "°";
      case "observe": return rover(a.rover) + " " + a.sensor + " sighting · " + Math.round(a.confidence * 100) + "%";
      case "load": return "Load setup";
      case "join": return "Connect " + a.name;
      case "leave": return "Disconnect " + a.name;
      case "addRover": return (a.rover.staged ? "Stage " : "Add ") + a.rover.name;
      case "addGateway": return "Add " + a.gateway.name;
      case "profile": return "Apply profile to " + link(a.profile.link);
      case "cut": case "restore": return (a.kind === "cut" ? "Cut " : "Restore ") + link(a.link);
      case "move": return "Move " + rover(a.rover) + " to " + coords(a.position);
      case "mode": return "Set " + rover(a.rover) + " task responses to " + a.mode;
      case "confirm": return "Confirm " + rover(a.rover) + " queue · " + a.order.join(", ");
      case "connect": case "disconnect": return (a.kind === "connect" ? "Connect " : "Disconnect ") + rover(a.rover);
      case "start": case "finish": return (a.kind === "start" ? "Start " : "Finish ") + task(a.task) + " on " + rover(a.rover);
      case "fail": return "Fail " + task(a.task) + " on " + rover(a.rover) + ". " + a.reason;
    }
  }

  function include(action: Action) {
    if (!focus) return true;
    if ("rover" in action) return selected(typeof action.rover === "string" ? action.rover : action.rover.key);
    if (action.kind === "addGateway") return selected(action.gateway.key);
    const target = "link" in action ? action.link : "profile" in action ? action.profile.link : undefined;
    return target && selected(target.kind === "field" ? target.rover : target.gateway);
  }

  for (const { at, seq, item } of frame.recent.toReversed()) {
    function row(who: string, message: string, hot = false) {
      const line = element("div");
      const stamp = element("time", time(at));
      stamp.title = at + " · #" + seq;
      line.append(stamp, element("b", who), element("span", message, hot ? "hot" : ""));
      rows.append(line);
    }
    switch (item.source) {
      case "control": {
        const { action, receipt } = item;
        if (include(action)) row(receipt.actor, describe(action) + (receipt.applied ? "" : " · Rejected · " + receipt.reason), !receipt.applied);
        break;
      }
      case "core": {
        if ("task" in item) {
          const work = tasks.find(t => t.id === item.task);
          if (!focus || (work && assignments.includes(work.assetId))) {
            row("Core", task(item.task) + " " + item.state, item.state === "failed");
          }
        } else if (selected(item.key)) {
          const contact = { yes: "in contact", no: "lost contact", unknown: "contact unknown" };
          row("Core", rover(item.key) + " " + contact[item.contact], item.contact === "no");
        }
        break;
      }
      case "rover": {
        if (!selected(item.key)) break;
        const update = item.update;
        if (update) {
          const verb = { running: "Started", done: "Finished", failed: "Failed", cancelled: "Cancelled" };
          const message = verb[update.state] + " " + task(update.taskId) + (update.reason ? ". " + update.reason : "");
          row(rover(item.key), message + (reports ? " · " + item.reportId : ""), update.state === "failed");
        } else if (reports) row(rover(item.key), (item.position ? coords(item.position) : "Reported") + " · " + item.reportId);
        break;
      }
      case "gateway": {
        const key = senders.get(item.reportId);
        if (reports && selected(key ?? item.gateway)) {
          row(gateway(item.gateway), "Received " + time(item.receivedAt) + " · Forwarded " + time(item.forwardedAt) + " · " + item.reportId);
        }
      }
    }
  }
  if (!rows.childElementCount) rows.append(element("small", "No matching events"));
  return rows;
}

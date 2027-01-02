import { element } from "./dom.ts";
import type { Action, Link } from "../model.ts";
import { coords, taskName, time, type Field, type Vehicle } from "./network.ts";

type Focus = { gateway: string; rovers: Vehicle[] };

export function trace(frame: Field, focus: Focus | undefined, reports: boolean) {
  const rows = document.createDocumentFragment();
  const rover = (key: string) => frame.byKey.get(key)?.name ?? key;
  const gateway = (key: string) => frame.gateway.get(key)?.name ?? key;
  const link = (l: Link) => l.kind === "field" ? rover(l.rover) + " Fieldlink" : gateway(l.gateway) + " DataLink";
  const keys = new Set(focus?.rovers.map(r => r.key));
  const selected = (key: string) => !focus || keys.has(key);
  const assignments = new Set(focus?.rovers.map(r => r.local.assignment?.assetId));
  const task = (id: string) => taskName(id, frame.task.get(id)?.action.command);

  const verb = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1);
  const connect = (on: boolean) => on ? "Connect " : "Disconnect ";
  function describe(a: Action) {
    if ("task" in a) return verb(a.kind) + " " + task(a.task) + " on " + rover(a.rover) + ("reason" in a ? ". " + a.reason : "");
    if ("link" in a) return verb(a.kind) + " " + link(a.link);
    if ("name" in a) return connect(a.kind === "join") + a.name;
    switch (a.kind) {
      case "patrol": return connect(a.connected) + "Patrol";
      case "recall": return "Patrol requested Return home for " + rover(a.rover);
      case "battery": return rover(a.rover) + " battery " + a.percentage + "%";
      case "tilt": return rover(a.rover) + " camera elevation " + a.elevation + "°";
      case "observe": return rover(a.rover) + " " + a.sensor + " sighting · " + Math.round(a.confidence * 100) + "%";
      case "load": return "Load setup";
      case "addRover": return (a.rover.staged ? "Stage " : "Add ") + a.rover.name;
      case "addGateway": return "Add " + a.gateway.name;
      case "profile": return "Apply profile to " + link(a.profile.link);
      case "move": return "Move " + rover(a.rover) + " to " + coords(a.position);
      case "mode": return "Set " + rover(a.rover) + " task responses to " + a.mode;
      case "confirm": return "Confirm " + rover(a.rover) + " queue · " + a.order.join(", ");
      case "connect": case "disconnect": return verb(a.kind) + " " + rover(a.rover);
    }
  }

  function include(action: Action) {
    if (!focus) return true;
    if ("rover" in action) return selected(typeof action.rover === "string" ? action.rover : action.rover.key);
    if (action.kind === "addGateway") return focus.gateway === action.gateway.key;
    const target = "link" in action ? action.link : "profile" in action ? action.profile.link : undefined;
    return target && (target.kind === "field" ? selected(target.rover) : focus.gateway === target.gateway);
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
          const work = frame.task.get(item.task);
          if (!focus || (work && assignments.has(work.assetId))) {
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
        if (reports && (!focus || assignments.has(item.assetId))) {
          row(gateway(item.gateway), "Received " + time(item.receivedAt) + " · Forwarded " + time(item.forwardedAt) + " · " + item.reportId);
        }
      }
    }
  }
  if (!rows.childElementCount) rows.append(element("small", "No matching events"));
  return rows;
}

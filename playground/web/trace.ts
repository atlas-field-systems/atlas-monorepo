import type { Action, Frame, Link, Rover } from "../model.ts";
import { coords, element, time } from "./network.ts";

export function trace(frame: Frame, focus: Rover[] | undefined, reports: boolean) {
  const rows = document.createDocumentFragment();
  const rover = (key: string) => frame.setup.rovers.find(r => r.key === key)?.name ?? key;
  const gateway = (key: string) => frame.setup.gateways.find(g => g.key === key)?.name ?? key;
  const link = (l: Link) => l.kind === "field" ? rover(l.rover) + " Fieldlink" : gateway(l.gateway) + " uplink";
  const selected = (key: string) => !focus || focus.some(r => r.key === key || r.via === key);
  const assignments = frame.rovers.filter(r => selected(r.key)).map(r => r.assignment?.assetId);
  const senders = new Map<string, string>();
  for (const { item } of frame.recent) {
    if (item.source === "rover") senders.set(item.reportId, item.key);
  }

  function describe(a: Action) {
    switch (a.kind) {
      case "load": return "Load setup";
      case "join": return "Join · " + a.name;
      case "leave": return "Leave · " + a.name;
      case "addRover": return (a.rover.staged ? "Stage " : "Add ") + a.rover.name;
      case "addGateway": return "Add " + a.gateway.name;
      case "profile": return link(a.profile.link) + " · Apply profile";
      case "cut": case "restore": return link(a.link) + " · " + (a.kind === "cut" ? "Cut" : "Restore");
      case "move": return rover(a.rover) + " · Move to " + coords(a.position);
      case "mode": return rover(a.rover) + " · Task responses " + a.mode;
      case "confirm": return rover(a.rover) + " · Confirm queue " + a.order.join(", ");
      case "connect": case "disconnect": return rover(a.rover) + " · " + (a.kind === "connect" ? "Connect" : "Disconnect");
      case "start": case "finish": return rover(a.rover) + (a.kind === "start" ? " · Start " : " · Finish ") + a.task;
      case "fail": return rover(a.rover) + " · Fail " + a.task + " · " + a.reason;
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
          const task = frame.core.picture.tasks?.find(t => t.id === item.task);
          if (!focus || (task && assignments.includes(task.assetId))) row("Core", item.task + " · " + item.state, item.state === "failed");
        } else if (selected(item.key)) row("Core", rover(item.key) + " · " + ({ yes:"In contact", no:"Lost contact", unknown:"Contact unknown" })[item.contact], item.contact === "no");
        break;
      }
      case "rover": {
        if (!selected(item.key)) break;
        const update = item.update;
        if (update) row(rover(item.key), [update.taskId, update.state, update.reason, reports && item.reportId].filter(Boolean).join(" · "), update.state === "failed");
        else if (reports) row(rover(item.key), (item.position ? coords(item.position) : "Reported") + " · " + item.reportId);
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

import { sameLink, type AtRover, type Frame, type Link, type Rover } from "../model.ts";

export type Selection = { kind: "core" } | { kind: "rover"; rover: string } | Link;

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

export function assetType(rover: Rover) {
  if (rover.type === "sensor") return "Sensor";
  return rover.type === "quadcopter" ? "Quadcopter" : "Rover";
}

export function coords(position: AtRover["position"]) {
  return [position.latitude, position.longitude].map(n => n.toFixed(5)).join(", ");
}

export function time(at: string) {
  return at.slice(11, 23);
}

export function cut(frame: Frame, link: Link) {
  return frame.cuts.some(c => sameLink(c, link));
}

export function stateAt(frame: Frame, rover: Rover) {
  const local = frame.rovers.find(r => r.key === rover.key);
  const core = frame.core.picture.assets.find(a => a.id === local?.assignment?.assetId);
  return { local, core };
}

export function activity(rover: Rover, local?: AtRover) {
  if (!local?.enabled) return rover.staged ? "Staged" : "Disconnected";
  if (!local.assignment) return "Connecting";
  if (local.received?.requestedSettings.pause) return "Paused";
  const head = local.queue[0];
  if (head) return head + (local.latest.some(t => t.taskId === head && t.state === "running") ? " running" : " queued");
  if (rover.type === "sensor") return "Sensor";
  if (rover.type === "quadcopter") return local.airborne ? "Airborne" : "Landed";
  return rover.route.length > 1 ? "Patrolling" : "Holding";
}

export function network(root: HTMLElement, select: (target: Selection) => void) {
  let topology = "";
  const refresh: Array<(frame: Frame, selection: Selection) => void> = [];

  function node(name: string, target: Selection) {
    const button = element("button", "", "node");
    const status = element("span");
    const detail = element("small");
    if (target.kind === "core") detail.id = "core-status";
    else {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("aria-hidden", "true");
      const use = document.createElementNS(svg.namespaceURI, "use");
      use.setAttribute("href", target.kind === "uplink" ? "#radio-mark" : "#rover-mark");
      svg.append(use);
      button.append(svg);
    }
    button.append(element("b", name), status, detail);
    button.title = name;
    button.onclick = () => select(target);
    refresh.push((frame, selection) => {
      const selected = target.kind === "core" ? selection.kind === "core"
        : target.kind === "uplink" ? selection.kind === "uplink" && target.gateway === selection.gateway
        : "rover" in selection && selection.rover === target.rover;
      button.setAttribute("aria-pressed", String(selected));
      if ("rover" in target) {
        const rover = frame.setup.rovers.find(r => r.key === target.rover)!;
        const { local, core } = stateAt(frame, rover);
        status.textContent = activity(rover, local);
        detail.textContent = core?.contact.status === "no" ? "Lost" : core?.id ?? "";
        detail.classList.toggle("hot", core?.contact.status === "no");
      } else if (target.kind === "uplink") {
        const assigned = frame.setup.rovers.filter(r => r.via === target.gateway)
          .map(r => stateAt(frame, r).local?.assignment?.assetId).filter(Boolean);
        const gateway = frame.core.picture.gateways.find(g => g.assetIds.some(id => assigned.includes(id)));
        const lost = gateway?.contact.status === "no";
        status.textContent = lost ? "No contact" : "Gateway";
        detail.textContent = assigned.length + (assigned.length === 1 ? " Asset" : " Assets");
        status.classList.toggle("hot", lost);
      } else {
        status.textContent = "Open Run";
        detail.textContent = frame.core.status === "live" ? "Live" : "Lost";
        detail.classList.toggle("hot", frame.core.status !== "live");
      }
    });
    return button;
  }

  function branch(link: Link, name: string) {
    const part = element("div", "", "branch");
    const wire = element("button", "", "wire");
    const caption = element("span");
    wire.append(caption);
    wire.setAttribute("aria-label", link.kind === "field" ? name + " Fieldlink" : name + " uplink");
    wire.title = name + (link.kind === "field" ? " IP Fieldlink" : " DataLink") + " · Traffic toward Core";
    wire.onclick = () => select(link);
    part.append(wire);
    refresh.push((frame, selection) => {
      const lost = cut(frame, link);
      const selected = (selection.kind === "field" || selection.kind === "uplink") && sameLink(selection, link);
      const sample = frame.measurements.find(m => sameLink(m.link, link));
      wire.setAttribute("aria-pressed", String(selected));
      part.classList.toggle("lost", lost);
      const rover = "rover" in selection && frame.setup.rovers.find(r => r.key === selection.rover);
      const onPath = rover && (link.kind === "field" ? link.rover === rover.key : link.gateway === rover.via);
      part.classList.toggle("lit", selected || !!onPath);
      caption.textContent = lost ? "Cut" : sample ? Math.round(sample.up.bytesPerSecond) + " B/s" : "IP";
    });
    return part;
  }

  return (frame: Frame, selection: Selection) => {
    const { gateways, rovers } = frame.setup;
    const signature = JSON.stringify([gateways, rovers.map(r => [r.key, r.name, r.via])]);
    if (signature !== topology) {
      topology = signature;
      refresh.length = 0;
      const groups = element("div", "", "branches");
      root.replaceChildren(node("Atlas Core", { kind: "core" }), groups);
      for (const gateway of gateways) {
        const link: Link = { kind: "uplink", gateway: gateway.key };
        const group = branch(link, gateway.name);
        group.append(node(gateway.name, link));
        groups.append(group);
        const assets = element("div", "", "branches");
        for (const rover of rovers.filter(r => r.via === gateway.key)) {
          const child = branch({ kind: "field", rover: rover.key }, rover.name);
          child.append(node(rover.name, { kind: "rover", rover: rover.key }));
          assets.append(child);
        }
        group.append(assets);
      }
    }
    for (const update of refresh) update(frame, selection);
  };
}

export function taskName(id: string, command?: string) {
  if (!command) return id;
  if (command === "takeoff") return "Take off " + id;
  return command[0].toUpperCase() + command.slice(1).replaceAll("-", " ") + " " + id;
}

export function compare(frame: Frame, rovers: Rover[]) {
  const grid = element("div", "", "readings");
  const altitude = (value?: number) => value === undefined ? "Unknown" : Math.round(value) + " m";
  const tilt = (value?: number) => value === undefined ? "Unknown" : value + "°";
  for (const rover of rovers) {
    const { local, core } = stateAt(frame, rover);
    const fix = core?.reports.find(r => r.report === "position");
    const position = element("span", fix ? coords(fix.position) : "Unknown", "numeric");
    if (fix) position.append(element("small", time(fix.measuredAt) + " UTC"));
    const status = core ? ({ yes: "In contact", no: "Lost contact", unknown: "Unknown" })[core.contact.status] : "Unknown";
    grid.append(
      element("h3", rover.name),
      element("h3", "At " + assetType(rover).toLowerCase()),
      element("h3", "At Core" + (core ? " · " + core.id : "")),
      element("span", "Status"),
      element("span", activity(rover, local)),
      element("span", [status, core?.catchingUp && "Catching up", core?.staleWork && "Stale work"].filter(Boolean).join(" · "),
        core?.contact.status === "no" ? "hot" : core?.staleWork ? "warn" : ""),
      element("span", "Position"),
      element("span", local ? coords(local.position) : "Unknown", "numeric"),
      position,
    );
    if (local?.position.altitude !== undefined || fix?.position.altitude !== undefined)
      grid.append(element("span", "Altitude"), element("span", altitude(local?.position.altitude)),
        element("span", altitude(fix?.position.altitude)));
    const battery = core?.reports.find(r => r.report === "battery");
    if (local?.battery !== undefined || battery)
      grid.append(element("span", "Battery"), element("span", local?.battery === undefined ? "Unknown" : local.battery + "%"),
        element("span", battery ? battery.percentage + "%" : "Unknown"));
    if (rover.type === "sensor") {
      const camera = core?.reports.find(r => r.report === "camera");
      grid.append(element("span", "Elevation"), element("span", tilt(local?.elevation)), element("span", tilt(camera?.orientation.elevation)));
      continue;
    }
    grid.append(
      element("span", "Queue"),
      element("span", local ? local.queue.join(", ") || "Empty" : "Unknown"),
      element("span", core?.queue ? core.queue.taskIds.join(", ") || "Empty" : "Unknown"),
    );
    const tasks = (frame.core.picture.tasks ?? []).filter(t => t.assetId === core?.id);
    const work = local?.received?.tasks ?? [];
    const ids = new Set([
      ...(local?.queue ?? []), ...work.map(t => t.id), ...(local?.latest ?? []).map(t => t.taskId).reverse(),
      ...tasks.map(t => t.id).reverse(),
    ]);
    for (const id of ids) {
      const update = local?.latest.find(t => t.taskId === id);
      const task = tasks.find(t => t.id === id);
      const received = work.find(t => t.id === id);
      const action = (task ?? received)?.action;
      const label = element("b", taskName(id, action?.command));
      if (action?.command === "move-to") label.append(element("small", coords(action.position)));
      const state = update?.state ?? (local?.queue.includes(id) ? "queued" : received ? "received" : "Unknown");
      const execution = task?.execution;
      grid.append(
        label,
        result(state, update?.reason),
        result(execution?.state ?? "Unknown", execution?.reason, execution?.cancelRequested),
      );
    }
  }
  return grid;
}

function result(state: string, reason?: string, cancelling?: boolean) {
  const value = element("b", state + (cancelling ? " · Cancel requested" : ""), state === "failed" ? "hot" : "");
  if (reason) value.append(element("small", reason));
  return value;
}

import { element } from "./dom.ts";
import { linkKey, sameLink, type AtRover, type Frame, type Link, type Rover } from "../model.ts";

export type Selection = { kind: "core" } | { kind: "rover"; rover: string } | Link;

export function assetType(rover: Rover) {
  return { sensor: "Sensor", quadcopter: "Quadcopter", rover: "Rover" }[rover.type ?? "rover"];
}

export function coords(position: AtRover["position"]) {
  return [position.latitude, position.longitude].map(n => n.toFixed(5)).join(", ");
}

export function time(at: string) {
  return at.slice(11, 23);
}

function byLink<T extends { link: Link }>(rows: T[]) {
  const data = new Map(rows.map(row => [linkKey(row.link), row]));
  return (link: Link) => data.get(linkKey(link));
}

// A field frame contains both ends of each connection. Join them once for the tree, controls and comparison.
export function inspect(frame: Frame) {
  const { assets, tasks = [] } = frame.core.picture;
  const records = new Map(assets.map(a => [a.id, a]));
  const devices = new Map(frame.rovers.map(r => [r.key, r]));
  const work = Map.groupBy(tasks, t => t.assetId);
  const cuts = new Set(frame.cuts.map(linkKey));
  const rovers = frame.setup.rovers.map(rover => {
    const local = devices.get(rover.key)!;
    const core = local.assignment && records.get(local.assignment.assetId);
    const head = local.queue[0];
    const running = local.latest.some(t => t.taskId === head && t.state === "running");
    const status = activity(rover, local, head, running);
    return { ...rover, local, core, status, running, tasks: core && work.get(core.id) || [] };
  });
  const groups = Map.groupBy(rovers, r => r.via);
  const gateways = new Map(frame.core.picture.gateways.map(g => [g.id, g]));
  const stations = frame.setup.gateways.map(g => ({
    ...g, core: gateways.get(frame.gatewayIds[g.key] ?? ""), rovers: groups.get(g.key) ?? [],
  }));
  return {
    ...frame, fleet: rovers, stations, byKey: new Map(rovers.map(r => [r.key, r])),
    gateway: new Map(stations.map(g => [g.key, g])), task: new Map(tasks.map(t => [t.id, t])),
    cut: (link: Link) => cuts.has(linkKey(link)), sample: byLink(frame.measurements),
    profile: byLink(frame.setup.profiles), handoff: byLink(frame.handoffs),
  };
}
export type Field = ReturnType<typeof inspect>;
export type Vehicle = Field["fleet"][number];

function activity(rover: Rover, local: AtRover, head: string | undefined, running: boolean) {
  if (!local.enabled) return rover.staged ? "Staged" : "Disconnected";
  if (!local.assignment) return "Connecting";
  if (local.received?.requestedSettings.pause) return "Paused";
  if (head) return head + (running ? " running" : " queued");
  if (rover.type === "sensor") return "Sensor";
  if (rover.type === "quadcopter") return local.airborne ? "Airborne" : "Landed";
  return rover.route.length > 1 ? "Patrolling" : "Holding";
}

export function network(root: HTMLElement, select: (target: Selection) => void) {
  let topology = "";
  const refresh: Array<(frame: Field, selection: Selection) => void> = [];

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
        const rover = frame.byKey.get(target.rover)!;
        const { core } = rover;
        status.textContent = rover.status;
        detail.textContent = core?.contact.status === "no" ? "Lost" : core?.id ?? "";
        detail.classList.toggle("hot", core?.contact.status === "no");
      } else if (target.kind === "uplink") {
        const station = frame.gateway.get(target.gateway)!;
        const assigned = station.rovers.filter(r => r.local.assignment);
        const lost = station.core?.contact.status === "no";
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
    const names = { field: [" Fieldlink", " IP Fieldlink"], uplink: [" uplink", " DataLink"] } as const;
    const [label, type] = names[link.kind];
    wire.setAttribute("aria-label", name + label);
    wire.title = name + type + " · Traffic toward Core";
    wire.onclick = () => select(link);
    part.append(wire);
    refresh.push((frame, selection) => {
      const lost = frame.cut(link);
      const selected = selection.kind === link.kind && sameLink(selection, link);
      const sample = frame.sample(link);
      wire.setAttribute("aria-pressed", String(selected));
      part.classList.toggle("lost", lost);
      const rover = "rover" in selection && frame.byKey.get(selection.rover);
      const onPath = rover && (link.kind === "field" ? link.rover === rover.key : link.gateway === rover.via);
      part.classList.toggle("lit", selected || !!onPath);
      caption.textContent = lost ? "Cut" : sample ? Math.round(sample.up.bytesPerSecond) + " B/s" : "IP";
    });
    return part;
  }

  return (frame: Field, selection: Selection) => {
    const { gateways, rovers } = frame.setup;
    const signature = JSON.stringify([gateways, rovers.map(r => [r.key, r.name, r.via])]);
    if (signature !== topology) {
      topology = signature;
      refresh.length = 0;
      const groups = element("div", "", "branches");
      root.replaceChildren(node("Atlas Core", { kind: "core" }), groups);
      for (const gateway of frame.stations) {
        const link: Link = { kind: "uplink", gateway: gateway.key };
        const group = branch(link, gateway.name);
        group.append(node(gateway.name, link));
        groups.append(group);
        const assets = element("div", "", "branches");
        for (const rover of gateway.rovers) {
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
  return command.charAt(0).toUpperCase() + command.slice(1).replaceAll("-", " ") + " " + id;
}

export function compare(rovers: Vehicle[]) {
  const grid = element("div", "", "readings");
  function reading(label: string, local: number | undefined, remote: number | undefined, unit: string) {
    const cell = (n?: number) => element("span", n === undefined ? "Unknown" : n + unit);
    grid.append(element("span", label), cell(local), cell(remote));
  }
  const meters = (value?: number) => value === undefined ? undefined : Math.round(value);
  for (const rover of rovers) {
    const { local, core, tasks } = rover;
    const fix = core?.reports.find(r => r.report === "position");
    const position = element("span", fix ? coords(fix.position) : "Unknown", "numeric");
    if (fix) position.append(element("small", time(fix.measuredAt) + " UTC"));
    const status = { yes: "In contact", no: "Lost contact", unknown: "Unknown" }[core?.contact.status ?? "unknown"];
    grid.append(
      element("h3", rover.name),
      element("h3", "At " + assetType(rover).toLowerCase()),
      element("h3", "At Core" + (core ? " · " + core.id : "")),
      element("span", "Status"),
      element("span", rover.status),
      element("span", [status, core?.catchingUp && "Catching up", core?.staleWork && "Stale work"].filter(Boolean).join(" · "),
        core?.contact.status === "no" ? "hot" : core?.staleWork ? "warn" : ""),
      element("span", "Position"),
      element("span", coords(local.position), "numeric"),
      position,
    );
    if (local.position.altitude !== undefined || fix?.position.altitude !== undefined)
      reading("Altitude", meters(local.position.altitude), meters(fix?.position.altitude), " m");
    const battery = core?.reports.find(r => r.report === "battery");
    if (local.battery !== undefined || battery) reading("Battery", local.battery, battery?.percentage, "%");
    if (rover.type === "sensor") {
      const camera = core?.reports.find(r => r.report === "camera");
      reading("Elevation", local.elevation, camera?.orientation.elevation, "°");
      continue;
    }
    grid.append(
      element("span", "Queue"),
      element("span", local.queue.join(", ") || "Empty"),
      element("span", core?.queue ? core.queue.taskIds.join(", ") || "Empty" : "Unknown"),
    );
    const work = local.received?.tasks ?? [];
    const ids = new Set([
      ...local.queue, ...work.map(t => t.id), ...local.latest.map(t => t.taskId).reverse(),
      ...tasks.map(t => t.id).reverse(),
    ]);
    for (const id of ids) {
      const update = local.latest.find(t => t.taskId === id);
      const task = tasks.find(t => t.id === id);
      const received = work.find(t => t.id === id);
      const action = (task ?? received)?.action;
      const label = element("b", taskName(id, action?.command));
      if (action?.command === "move-to") label.append(element("small", coords(action.position)));
      const state = update?.state ?? (local.queue.includes(id) ? "queued" : received ? "received" : "Unknown");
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

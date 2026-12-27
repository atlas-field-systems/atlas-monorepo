import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  isEntry,
  type Api,
  type Asset,
  type AssetReport,
  type Availability,
  type GatewayRecord,
  type Records,
  type Reply,
} from "@atlas-field-systems/api";

function unsupported(available: Availability, declared: Availability) {
  return available.find((command) => !declared.includes(command));
}

function applyReport(asset: Asset, measurement: AssetReport) {
  const index = asset.reports.findIndex((current) =>
    measurement.report === "setting"
      ? current.report === "setting" && current.setting === measurement.setting
      : current.report === measurement.report,
  );
  if (index === -1) asset.reports.push(measurement);
  else if (asset.reports[index].measuredAt <= measurement.measuredAt)
    asset.reports[index] = measurement;
  else return false;
  return true;
}

export function openRun(
  data: string,
  clock: () => Date,
  publish: (records: Records, lateReport?: Api["LateReport"]) => void,
) {
  const now = () => clock().toISOString();
  const run = now();
  const path = join(data, run + ".jsonl");
  const db = new DatabaseSync(join(data, "atlas.sqlite"));
  db.exec("CREATE TABLE IF NOT EXISTS counters(kind TEXT PRIMARY KEY, last INTEGER NOT NULL)");
  const next = db.prepare(
    "INSERT INTO counters VALUES (?,1) ON CONFLICT(kind) DO UPDATE SET last=last+1 RETURNING last",
  );
  function id(kind: "G" | "A") {
    return kind + String(next.get(kind)!.last);
  }

  const gateways = new Map<string, GatewayRecord>();
  const history = new Map<
    string,
    {
      registration: Api["AssetRegistered"];
      verdict: Asset["contact"];
      connections: (Api["Connected"] | Api["Disconnected"])[];
      changes: (
        | Api["BacklogReceived"]
        | Api["ContactReceived"]
        | Api["AvailabilityReceived"]
        | Api["Measured"]
      )[];
    }
  >();
  const assets = new Map<string, Asset>();
  function append(entry: Api["Entry"]) {
    if (!isEntry(entry)) throw Error("Invalid Run entry");
    appendFileSync(path, JSON.stringify(entry) + "\n");
    if (entry.type === "registered")
      history.set(entry.asset.id, {
        registration: structuredClone(entry),
        changes: [],
        verdict: entry.asset.contact,
        connections: [],
      });
    if (
      entry.type === "backlog" ||
      entry.type === "contact" ||
      entry.type === "availability" ||
      entry.type === "measured"
    )
      history.get(entry.source)!.changes.push(entry);
  }
  append({ type: "started", source: "core", actor: "core", decidedAt: run });

  function connection(gateway: GatewayRecord, entry: Api["Connected"] | Api["Disconnected"]) {
    append(entry);
    const online = entry.type === "connected";
    gateway.contact = online
      ? { status: "yes", lastContactAt: entry.decidedAt }
      : { ...gateway.contact, status: "no" };
    const affected = gateway.assetIds.map((id) => {
      const timeline = history.get(id)!;
      timeline.connections.push(entry);
      const asset = assets.get(id)!;
      asset.contact = online ? timeline.verdict : { status: "no" };
      return asset;
    });
    publish({ gateways: [gateway], assets: affected });
  }
  function disconnect(session: Api["Session"]) {
    const entry: Api["Disconnected"] = {
      type: "disconnected",
      source: "core",
      actor: "core",
      session,
      decidedAt: now(),
    };
    if (session.kind === "gateway") connection(gateways.get(session.id)!, entry);
    else append(entry);
  }
  function identify(input: Api["Connect"]): Api["Session"] | "busy" | "unknown" {
    if (input.kind === "interface") {
      const actor: Api["InterfaceSession"] = {
        kind: input.kind,
        id: input.deviceId,
        name: input.name,
        role: "admin",
      };
      append({ type: "connected", actor, source: "core", decidedAt: now() });
      return actor;
    }
    const existing = input.gatewayId ? gateways.get(input.gatewayId) : undefined;
    if (input.gatewayId && !existing) return "unknown";
    if (existing && existing.contact.status === "yes") return "busy";
    const actor = { kind: input.kind, id: input.gatewayId ?? id("G"), name: input.name };
    const gateway: GatewayRecord = {
      ...(existing ?? { id: actor.id, assetIds: [], contact: { status: "unknown" } }),
      name: actor.name,
    };
    connection(gateway, { type: "connected", actor, source: "core", decidedAt: now() });
    gateways.set(actor.id, gateway);
    return actor;
  }
  function request(actor: Api["Session"], message: Api["Request"]): Reply {
    const { requestId } = message;
    const refuse = (reason: string): Reply => ({ type: "refused", requestId, reason });
    if (actor.kind !== "gateway") return refuse("Gateway required");

    const gateway = gateways.get(actor.id)!;
    if (message.type === "health") {
      const { health } = message;
      if (gateway.health !== health) {
        append({ type: "health", source: actor.id, actor, health, receivedAt: now() });
        gateway.health = health;
        publish({ gateways: [gateway], assets: [] });
      }
      return { type: "accepted", requestId };
    }
    if (message.type !== "register") {
      const { assetId } = message;
      if (!gateway.assetIds.includes(assetId))
        return refuse("Asset is not registered to this Gateway");
      const asset = assets.get(assetId)!;
      if (message.type === "backlog") {
        const { gatewayPending, fieldlinkPending } = message;
        const catchingUp = gatewayPending || fieldlinkPending;
        if (asset.catchingUp !== catchingUp) {
          append({
            type: "backlog",
            source: assetId,
            actor,
            gatewayPending,
            fieldlinkPending,
            receivedAt: now(),
          });
          asset.catchingUp = catchingUp;
          publish({ gateways: [], assets: [asset] });
        }
        return { type: "accepted", requestId };
      }
      if (message.type === "contact") {
        const { status } = message;
        if (asset.contact.status !== status) {
          append({ type: "contact", source: assetId, actor, status, receivedAt: now() });
          asset.contact = { status };
          history.get(assetId)!.verdict = asset.contact;
          publish({ gateways: [], assets: [asset] });
        }
        return { type: "accepted", requestId };
      }
      if (message.type === "availability") {
        const { availableCommands } = message;
        const command = unsupported(availableCommands, asset.description.commands);
        if (command) return refuse(`Command ${command} not declared`);
        append({
          type: "availability",
          source: assetId,
          actor,
          availableCommands,
          receivedAt: now(),
        });
        asset.availability = availableCommands;
        publish({ gateways: [], assets: [asset] });
        return { type: "accepted", requestId };
      }
      const { measurement, reportId } = message;
      if (measurement.report === "setting") {
        if (!asset.description.settings.includes(measurement.setting))
          return refuse(`Setting ${measurement.setting} not declared`);
      } else if (!asset.description.reports.includes(measurement.report)) {
        const kind = measurement.report;
        return refuse(`${kind[0].toUpperCase() + kind.slice(1)} not declared`);
      }
      const receivedAt = now();
      append({ type: "measured", source: assetId, actor, measurement, receivedAt });
      const trace = {
        run,
        gatewayId: actor.id,
        assetId,
        reportId,
        report: measurement.report,
        measuredAt: measurement.measuredAt,
        receivedAt,
      };
      appendFileSync(join(data, "diagnostics.log"), JSON.stringify(trace) + "\n");
      if (applyReport(asset, measurement)) publish({ gateways: [], assets: [asset] });
      else publish({ gateways: [], assets: [] }, { assetId, receivedAt, measurement });
      return { type: "accepted", requestId };
    }
    const { name, description, availableCommands } = message.asset;
    const command = unsupported(availableCommands, description.commands);
    if (command) return refuse(`Command ${command} not declared`);
    const asset: Asset = {
      id: id("A"),
      name,
      description,
      availability: availableCommands,
      contact: { status: "unknown" },
      catchingUp: false,
      requestedSettings: {},
      reports: [],
      wantedQueue: [],
    };
    append({ type: "registered", source: actor.id, actor, asset, decidedAt: now() });
    assets.set(asset.id, asset);
    gateway.assetIds.push(asset.id);
    publish({ gateways: [gateway], assets: [asset] });
    return { type: "accepted", requestId, assetId: asset.id, lastThread: 0 };
  }
  function assetAt(assetId: string, at: string) {
    const timeline = history.get(assetId);
    if (!timeline || timeline.registration.decidedAt > at) return;
    const asset = structuredClone(timeline.registration.asset);
    for (const change of timeline.changes) {
      if (change.type === "backlog") {
        if (change.receivedAt <= at)
          asset.catchingUp = change.gatewayPending || change.fieldlinkPending;
      } else if (change.type === "contact") {
        if (change.receivedAt <= at) asset.contact = { status: change.status };
      } else if (change.type === "availability") {
        if (change.receivedAt <= at) asset.availability = change.availableCommands;
      } else if (change.measurement.measuredAt <= at) applyReport(asset, change.measurement);
    }
    const connection = timeline.connections.findLast((event) => event.decidedAt <= at);
    if (connection?.type === "disconnected") asset.contact = { status: "no" };
    return { run, at, asset };
  }
  function trail(assetId: string) {
    const timeline = history.get(assetId);
    if (!timeline) return;
    const points: Api["TrailPoint"][] = [];
    for (const change of timeline.changes) {
      if (change.type === "measured" && change.measurement.report === "position")
        points.push({ measurement: change.measurement, receivedAt: change.receivedAt });
    }
    points.sort((a, b) => a.measurement.measuredAt.localeCompare(b.measurement.measuredAt));
    return { run, assetId, points };
  }
  return {
    run,
    identify,
    disconnect,
    heartbeat(session: Api["Session"]) {
      if (session.kind !== "gateway") return;
      const gateway = gateways.get(session.id)!;
      gateway.contact.lastContactAt = now();
      publish({ gateways: [gateway], assets: [] });
    },
    request,
    trail,
    assetAt,
    records: () => ({ gateways: [...gateways.values()], assets: [...assets.values()] }),
    close: () => db.close(),
  };
}

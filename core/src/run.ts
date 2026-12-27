import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  isEntry,
  type Api,
  type Asset,
  type Availability,
  type GatewayRecord,
  type Records,
  type Reply,
} from "@atlas-field-systems/api";

function unsupported(available: Availability, declared: Availability) {
  return available.find((command) => !declared.includes(command));
}

export function openRun(data: string, clock: () => Date, publish: (records: Records) => void) {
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
  const trails = new Map<string, Api["TrailPoint"][]>();
  const assets = new Map<string, Asset>();
  function append(entry: Api["Entry"]) {
    if (!isEntry(entry)) throw Error("Invalid Run entry");
    appendFileSync(path, JSON.stringify(entry) + "\n");
  }
  append({ type: "started", source: "core", actor: "core", decidedAt: run });

  function identify(input: Api["Connect"]): Api["Session"] {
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
    const actor = { kind: input.kind, id: id("G"), name: input.name };
    append({ type: "connected", actor, source: "core", decidedAt: now() });
    const gateway = { id: actor.id, name: actor.name, assetIds: [] };
    gateways.set(actor.id, gateway);
    publish({ gateways: [gateway], assets: [] });
    return actor;
  }
  function request(actor: Api["Session"], message: Api["Request"]): Reply {
    const { requestId } = message;
    const refuse = (reason: string): Reply => ({ type: "refused", requestId, reason });
    if (actor.kind !== "gateway") return refuse("Gateway required");

    const gateway = gateways.get(actor.id)!;
    if (message.type !== "register") {
      const { assetId } = message;
      if (!gateway.assetIds.includes(assetId))
        return refuse("Asset is not registered to this Gateway");
      const asset = assets.get(assetId)!;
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
      if (!asset.description.reports.includes("position")) return refuse("Position not declared");
      const point = { measurement, receivedAt: now() };
      append({ type: "measured", source: assetId, actor, ...point, reportId });
      trails.get(assetId)!.push(point);
      const current = asset.reports[0];
      if (!current || current.measuredAt <= measurement.measuredAt) {
        asset.reports = [measurement];
        publish({ gateways: [], assets: [asset] });
      }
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
    trails.set(asset.id, []);
    assets.set(asset.id, asset);
    gateway.assetIds.push(asset.id);
    publish({ gateways: [gateway], assets: [asset] });
    return { type: "accepted", requestId, assetId: asset.id, lastThread: 0 };
  }
  function trail(assetId: string) {
    const points = trails.get(assetId);
    if (points)
      return {
        run,
        assetId,
        points: points.toSorted((a, b) =>
          a.measurement.measuredAt.localeCompare(b.measurement.measuredAt),
        ),
      };
  }
  return {
    run,
    identify,
    request,
    trail,
    records: () => ({ gateways: [...gateways.values()], assets: [...assets.values()] }),
    close: () => db.close(),
  };
}

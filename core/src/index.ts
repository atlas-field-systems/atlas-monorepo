import { openMaps } from "./maps/index.js";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { json as readJson } from "node:stream/consumers";
import type { IncomingMessage } from "node:http";
import type { HeightAt } from "./regions.js";
import { performance } from "node:perf_hooks";
import { statfsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer } from "node:https";
import { once } from "node:events";
import { admin, controlDenied, credit, openRun, type RunRecords, type WorkChange } from "./run.js";
import { WebSocketServer, WebSocket } from "ws";
import * as api from "@atlas-field-systems/api";
import type { Api } from "@atlas-field-systems/api";

function isObject(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null;
}

// Preserve recognizable Command inputs without copying arbitrary request fields into history.
function attemptedAction(input: unknown) {
  if (!isObject(input)) return;
  const { command, altitude, position } = input;
  const action = {
    command, altitude,
    position: isObject(position)
      ? { latitude: position.latitude, longitude: position.longitude, altitude: position.altitude }
      : undefined,
  };
  if (api.isAttemptedAction(action)) return action;
  const name = { command };
  if (api.isAttemptedAction(name)) return name;
}

async function readUpload(req: IncomingMessage) {
  const body = Readable.toWeb(req);
  assert(body instanceof ReadableStream);
  const form = await new Response(body, {
    headers: { "Content-Type": req.headers["content-type"] ?? "" },
  }).formData();
  const metadata = form.get("metadata"), file = form.get("content");
  if (typeof metadata !== "string" || !(file instanceof Blob)) return;
  const input: unknown = JSON.parse(metadata);
  if (api.isUpload(input)) return { input, bytes: await file.bytes() };
}

function activitySummary(event: Api["ActivityEvent"]): Api["ActivityEvent"] {
  if (event.type !== "management") return event;
  const { source, actor, decidedAt, gatewayId, action, outcome } = event;
  return {
    type: "managementSummary", source, actor, decidedAt, gatewayId,
    operation: action.type, target: action.target, status: outcome.status,
  };
}

function operationalFeature({ attribution, ...feature }: Api["AttributedFeature"]): Api["OperationalFeature"] {
  return { ...feature, createdAt: attribution.createdAt };
}

function operationalTask({ attribution, cancellation, ...task }: Api["AttributedTask"]): Api["OperationalTask"] {
  return {
    ...task, createdAt: attribution.createdAt,
    cancellation: cancellation && {
      requestedAt: cancellation.requestedAt,
      confirmedAt: cancellation.confirmedAt,
      confirmedBy: cancellation.confirmedBy,
    },
  };
}

function decision(entry: WorkChange, full: boolean): Api["WorkDecision"] {
  if ("receivedAt" in entry) {
    const { actor, source, ...report } = entry;
    const gatewayId = actor.id;
    if (!("assetId" in report)) return { ...report, gatewayId };
    const { assetId, ...delivery } = report;
    return { ...delivery, gatewayId };
  }
  const { decidedAt, actor } = entry;
  if (entry.type === "taskRequested") {
    const task = full ? entry.task : operationalTask(entry.task);
    return { type: "accepted", decidedAt, task, targets: entry.targets };
  }
  const requestedBy = full && actor.kind !== "gateway" ? credit(actor) : undefined;
  if (entry.type !== "commandRefused") {
    const { source, actor, assetId, ...change } = entry;
    return { ...change, requestedBy };
  }
  const { action, doItNow, reason } = entry;
  return {
    type: "refused", decidedAt, requestedBy, action, doItNow,
    reason: !full && reason === controlDenied ? "Permission denied" : reason,
  };
}

function view(session: Api["Session"], records: RunRecords, assetSource: (id: string) => string | undefined): Api["Records"] {
  if (admin(session)) return records;
  const gateways = records.gateways.map(gateway => {
    if (!("settings" in gateway)) return gateway;
    const { settings, fieldlink: { type, diagnostics }, ...shared } = gateway;
    return { ...shared, fieldlink: { type, diagnostics } };
  });
  if (session.kind !== "gateway") {
    const pluginControls = session.kind === "plugin" ? records.pluginControls?.filter(p => p.pluginId === session.id) : undefined;
    return { ...records, gateways, pluginControls };
  }
  return {
    gateways, area: records.area, plugins: records.plugins, observations: records.observations, assets: records.assets,
    jobs: records.jobs?.map(({ attribution, ...job }) => ({ ...job, createdAt: attribution.createdAt })),
    objects: records.objects?.map(({ attribution, ...file }) => ({
      ...file, createdAt: attribution.createdAt, assetId: assetSource(file.id),
    })),
    features: records.features?.map(operationalFeature),
    tasks: records.tasks?.map(operationalTask),
  };
}

type Options = {
  localInterface?: string;
  interfaces?: string[];
  mode?: Api["RunMode"];
  initialAdmin?: Api["Login"];
  data: string;
  key: Buffer;
  cert: string;
  mapFetch?: (url: string) => Promise<Response>;
  heightAt?: HeightAt;
  now?: () => Date;
  port?: number;
  listenOnNetwork?: boolean;
};
export async function startCore(options: Options) {
  const server = createServer({ key: options.key, cert: options.cert });
  function allowed(origin: string | undefined) {
    return (
      origin === undefined ||
      origin === url ||
      (origin.startsWith("https://") &&
        (origin === options.localInterface || options.interfaces?.includes(origin) === true)) ||
      (mode === "normal" && origin === "https://atlasinterface.com")
    );
  }
  const sockets = new WebSocketServer({
    server,
    verifyClient: ({ req }: { req: import("node:http").IncomingMessage }) =>
      allowed(req.headers.origin),
  });
  const uploadTokens = new Map<string, WebSocket>();
  const historyTokens = new Map<string, WebSocket>();
  const ready = new Map<WebSocket, Api["Session"]>();
  function detach(peer: WebSocket, actor?: Api["InterfaceSession"]) {
    const session = ready.get(peer);
    if (!session) return;
    ready.delete(peer);
    if (
      session.kind === "interface" &&
      [...ready.values()].some((user) => user.kind === "interface" && user.id === session.id)
    )
      return;
    state.disconnect(session, actor);
  }
  function closeRevoked() {
    for (const [peer, user] of ready)
      if (user.kind === "interface" && state.auth && !state.auth.active(user.id)) {
        detach(peer);
        peer.close(4001, "Session ended");
      }
  }
  function send(socket: WebSocket, message: Api["ServerMessage"]) {
    if (!api.isServerMessage(message)) throw Error("Invalid Core message");
    socket.send(JSON.stringify(message));
  }
  const clock = options.now ?? (() => new Date());
  function broadcast(records: RunRecords, lateReport?: Api["LateReport"]) {
    for (const [socket, session] of ready) {
      if (socket.readyState !== socket.OPEN) continue;
      const visible = view(session, records, state.assetSource);
      if (session.kind === "gateway") {
        if (!lateReport && !Object.values(visible).some((v: unknown) => Array.isArray(v) ? v.length : v)) continue;
        state.recordDispatch(session.id, records);
      }
      const activityCount = session.kind === "interface" ? state.activityCount : undefined;
      send(socket, { type: "update", records: visible, lateReport, activityCount });
    }
  }
  const mode = options.mode ?? "open";
  const maps = openMaps(options.data, options.mapFetch);
  const heightAt = options.heightAt ?? maps.heightAt;
  let state = openRun(options.data, mode, clock, broadcast, heightAt, options.initialAdmin);
  let download: AbortController | undefined;
  function prepare(outline: Api["AreaOutline"]) {
    download?.abort();
    download = new AbortController();
    const { signal } = download;
    void maps
      .prepare(outline, signal, (percent) => state.updateArea("downloading", percent))
      .catch(() => {
        if (!signal.aborted) state.updateArea("failed");
      });
  }
  if (state.area?.status === "downloading") prepare(state.area.outline);
  const boot = Date.parse(state.startedAt);
  // One sample a second. The oldest kept is up to five seconds back.
  const samples = [performance.eventLoopUtilization()];
  const sampling = setInterval(() => {
    if (samples.push(performance.eventLoopUtilization()) > 5) samples.shift();
  }, 1000);
  let closing: Promise<void> | undefined;
  async function shutdown(archived: boolean) {
    download?.abort();
    const closed = Promise.all([once(sockets, "close"), once(server, "close")]);
    clearInterval(sampling);
    sockets.close();
    for (const socket of sockets.clients) socket.terminate();
    server.close();
    await closed;
    if (!archived) state.close();
  }
  function endRun(actor: Api["Ended"]["actor"], stop: boolean, acknowledge?: () => void) {
    state.archive(actor, stop);
    uploadTokens.clear();
    historyTokens.clear();
    if (stop) {
      ready.clear();
      return (closing = shutdown(true));
    }
    state = openRun(options.data, mode, clock, broadcast, heightAt, undefined, false);
    acknowledge?.();
    for (const peer of sockets.clients)
      peer.close(state.auth && ready.get(peer)?.kind === "interface" ? 4001 : 4000, "Run ended");
    ready.clear();
  }
  server.on("request", async (req, res) => {
    const { method, headers: { origin, authorization = "" } } = req;
    const [path = "", query] = (req.url ?? "").split("?");
    const { run, auth } = state;
    const prefix = `/runs/${run}/`;
    const resource = path.startsWith(prefix) ? path.slice(prefix.length) : "";
    const jobId = /^jobs\/(J\d+)\/results$/.exec(resource)?.[1];
    const end = (code: number) => res.writeHead(code).end();
    function json<T>(valid: (value: unknown) => value is T, value: NoInfer<T>, invalid = 500) {
      if (!valid(value)) return end(invalid);
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    }
    function active(peer?: WebSocket) {
      if (peer?.readyState === WebSocket.OPEN) return ready.get(peer);
    }

    if (!allowed(origin)) return end(403);
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      if (method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET, POST");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        return end(204);
      }
    }
    res.setHeader("Cache-Control", "no-store");
    if (auth && method === "POST" && path === "/login") {
      let body = "";
      req.setEncoding("utf8");
      try {
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 16384) return end(413);
        }
        const input: unknown = JSON.parse(body);
        if (!api.isLogin(input)) return end(400);
        const result = await auth.login(input);
        return result ? json(api.isSignedIn, result) : end(401);
      } catch {
        return end(400);
      }
    }

    if (method === "POST" && (resource === "objects" || resource === "maps/providers" || jobId)) {
      const peer = uploadTokens.get(authorization);
      if (!active(peer)) return end(401);
      if (resource === "objects") {
        const upload = await readUpload(req).catch(() => undefined);
        if (!upload) return end(400);
        const actor = active(peer);
        if (!actor) return end(401);
        return json(api.isUploadReply, state.upload(actor, upload.input, upload.bytes));
      }
      const input = await readJson(req).catch(() => undefined);
      if (!isObject(input) || !api.isRequestId(input.requestId)) return end(400);
      const actor = active(peer);
      if (!actor) return end(401);
      const { requestId } = input;
      const refuse = (reason: string): Api["Refused"] => ({ type: "refused", requestId, reason });
      if (jobId) {
        const reply = api.isReplaceJobResults(input) ? state.replaceJobResults(actor, jobId, input)
          : refuse("Check the Job results before sending them again.");
        return json(api.isJobResultsReply, reply);
      }
      if (!admin(actor) || (auth && !auth.active(actor.id)))
        return json(api.isMapProvidersReply, refuse("Only an Admin can do this."));
      if (!api.isSetMapProviders(input))
        return json(api.isMapProvidersReply, refuse("Choose a map provider and a terrain provider from the list."));
      try {
        const providers = maps.select(input.selection);
        state.providersSelected(actor, providers);
        return json(api.isMapProvidersReply, { type: "accepted", requestId, providers });
      } catch {
        return end(500);
      }
    }

    const signedIn = auth?.authenticated(authorization);
    const reader = active(historyTokens.get(authorization));
    if (auth && !signedIn) {
      if (method !== "GET") return end(401);
      if (reader?.kind !== "plugin" && !(authorization.startsWith("Bearer ") && auth.program("gateway", authorization.slice(7), run)))
        return end(401);
    }
    if (auth && method === "POST" && path === "/logout") {
      auth.logout(authorization);
      closeRevoked();
      return end(204);
    }
    if (method === "POST" && path === "/ticket")
      return auth ? json(api.isLiveTicket, auth.issue(authorization)) : end(401);
    if (method !== "GET" || !resource) return end(404);

    const full = !!(signedIn || reader);
    const params = new URLSearchParams(query);
    if (resource === "maps") return json(api.isMapInfo, maps.info);
    if (resource === "maps/providers") {
      if (signedIn?.role !== "admin" && !admin(reader)) return end(403);
      return json(api.isMapProviders, maps.providers());
    }
    if (resource === "maps/height") {
      const latitude = Number(params.get("latitude")?.trim() || NaN);
      const longitude = Number(params.get("longitude")?.trim() || NaN);
      if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)) return end(400);
      try {
        const height = await heightAt({ latitude, longitude });
        return height === undefined ? end(503) : json(api.isGroundHeight, { height }, 503);
      } catch {
        return end(503);
      }
    }
    if (resource.startsWith("maps/")) {
      const match = /^maps\/(tiles|terrain)\/(\d+)\/(\d+)\/(\d+)$/.exec(resource);
      if (!match) return end(400);
      const z = Number(match[2]), x = Number(match[3]), y = Number(match[4]);
      const kind = match[1] === "tiles" ? "tiles" : "terrain";
      if (z > maps.info[kind].maxZoom || x >= 2 ** z || y >= 2 ** z) return end(400);
      try {
        const bytes = await (kind === "tiles" ? maps.vectorTile : maps.terrainTile)(z, x, y);
        if (bytes === undefined) return end(404);
        const mime = kind === "terrain" ? "image/png" : "application/vnd.mapbox-vector-tile";
        return res.writeHead(200, { "Content-Type": mime }).end(bytes);
      } catch {
        return end(503);
      }
    }
    if (resource === "activity") {
      if (!signedIn && reader?.kind !== "interface") return end(403);
      const after = Number(params.get("after") ?? 0);
      const through = Number(params.get("through") ?? state.activityCount);
      if (!Number.isSafeInteger(after) || !Number.isSafeInteger(through) ||
          after < 0 || through < after || through > state.activityCount) return end(400);
      const events = state.activity(after, through);
      return json(api.isActivity, {
        run, events: signedIn && signedIn.role !== "admin" ? events.map(activitySummary) : events,
      });
    }
    if (jobId) {
      const results = state.jobResults(jobId);
      return results ? json(api.isJobResults, { run, jobId, results }) : end(404);
    }
    const fileId = /^objects\/(F\d+)$/.exec(resource)?.[1];
    if (fileId) {
      const bytes = state.download(fileId);
      if (!bytes) return end(404);
      return res.writeHead(200, {
        "Content-Type": "application/octet-stream", "Content-Disposition": "attachment",
      }).end(bytes);
    }
    const featureId = /^features\/(M\d+)$/.exec(resource)?.[1];
    if (featureId) {
      const events = state.featureHistory(featureId);
      if (!events) return end(404);
      const project = ({ type, decidedAt, feature }: Api["FeatureEvent"]) =>
        ({ type, decidedAt, feature: operationalFeature(feature) });
      const [first, ...rest] = events;
      return json(api.isFeatureHistory, {
        run, featureId, events: full ? events : [project(first), ...rest.map(project)],
      });
    }
    const sighting = /^observations\/([AP]\d+)\/([1-9]\d*)$/.exec(resource);
    if (sighting) {
      const sourceId = sighting[1]!, thread = Number(sighting[2]);
      const sightings = state.sightings(sourceId, thread);
      return sightings ? json(api.isSightingHistory, { run, sourceId, thread, sightings }) : end(404);
    }
    const match = /^assets\/(A\d+)\/(trail|state|work)$/.exec(resource);
    if (!match) return end(404);
    const assetId = match[1]!, section = match[2];
    if (section === "work") {
      const decisions = state.workHistory(assetId)?.map(entry => decision(entry, full));
      return decisions ? json(api.isWorkHistory, { run, assetId, decisions }) : end(404);
    }
    if (section === "state") {
      const at = params.get("at");
      if (!api.isInstant(at)) return end(400);
      const past = state.assetAt(assetId, at);
      if (!past) return end(404);
      const tasks = full ? past.tasks : past.tasks?.map(operationalTask);
      return json(api.isAssetState, { run, at, asset: past.asset, tasks });
    }
    const trail = state.trail(assetId);
    return trail ? json(api.isTrail, trail) : end(404);
  });
  sockets.on("connection", (socket) => {
    const uploadToken = randomUUID();
    let historyToken: string | undefined;
    let session: Api["Session"] | undefined;
    let pulse: ReturnType<typeof setInterval>;
    const silence = setTimeout(() => socket.terminate(), 5000);
    socket.on("close", () => {
      uploadTokens.delete("Bearer " + uploadToken);
      if (historyToken) historyTokens.delete("Bearer " + historyToken);
      clearInterval(pulse);
      clearTimeout(silence);
      detach(socket);
    });
    socket.on("error", () => socket.terminate());
    socket.addEventListener("message", ({ data }) => {
      if (socket.readyState !== socket.OPEN) return;
      if (typeof data !== "string") return socket.close(1003);
      let input: unknown;
      try {
        input = JSON.parse(data);
      } catch {
        return socket.close(1007);
      }
      if (!session) {
        const version = isObject(input) && input.version;
        if (version !== api.version) {
          send(socket, { type: "versionMismatch", version: api.version });
          return socket.close(1008);
        }
        if (!api.isConnect(input)) return socket.close(1008);
        const result = state.identify(input);
        if (typeof result === "string") {
          const errors = {
            signIn: [4001, "Sign in required"],
            open: [4001, "Open Run"],
            ticket: [4001, "Invalid live ticket"],
            key: [4001, "Invalid program key"],
            invalid: [1008, "Invalid Plugin Job declaration"],
            busy: [4009, "Program still connected"],
            unknown: [4004, "Unknown Gateway"],
          } as const;
          const [code, reason] = errors[result];
          return socket.close(code, reason);
        }
        session = result;
        if (session.kind === "plugin" || (!state.auth && session.kind === "interface")) {
          historyToken = randomUUID();
          historyTokens.set("Bearer " + historyToken, socket);
        }
        uploadTokens.set("Bearer " + uploadToken, socket);
        const records = state.records();
        if (session.kind === "gateway") state.recordDispatch(session.id, records);
        send(socket, {
          type: "snapshot",
          activityCount: session.kind === "interface" ? state.activityCount : undefined,
          lastThread: session.kind === "plugin" ? state.lastThread(session.id) : undefined,
          uploadToken,
          historyToken,
          version: api.version,
          mode,
          run: state.run,
          session,
          records: view(session, records, state.assetSource),
        });
        ready.set(socket, session);
        silence.refresh();
        pulse = setInterval(() => send(socket, { type: "heartbeat" }), 1000);
      } else if (session.kind === "interface" && state.auth && !state.auth.active(session.id)) {
        socket.close(4001, "Session ended");
      } else if (api.isHeartbeat(input)) {
        silence.refresh();
        state.heartbeat(session);
      } else if (api.isRequest(input)) {
        const { requestId } = input;
        const refuse = (reason: string) => send(socket, { type: "refused", requestId, reason });
        const accept = () => send(socket, { type: "accepted", requestId });
        if (input.type === "manageGateway") {
          const target = [...ready].find(
            ([peer, user]) =>
              user.kind === "gateway" &&
              user.id === input.gatewayId &&
              peer.readyState === peer.OPEN,
          );
          const reply = state.manage(session, input, !!target);
          if (target && reply.type === "accepted")
            send(target[0], {
              type: "management",
              managementId: reply.managementId,
              action: input.action,
            });
          return send(socket, reply);
        }
        if (input.type === "service") {
          if (session.kind !== "interface")
            return refuse("Interface required");
          const now = clock().getTime();
          const disk = statfsSync(options.data);
          return send(socket, {
            type: "accepted",
            requestId,
            status: {
              health: disk.bavail ? "ok" : "storageFull",
              uptimeMs: now - boot,
              runDurationMs: now - Date.parse(state.run),
              connected: state.connected(),
              load: performance.eventLoopUtilization(samples[0]).utilization,
              usedBytes: (disk.blocks - disk.bfree) * disk.bsize,
              totalBytes: disk.blocks * disk.bsize,
            },
          });
        }
        if (input.type === "disconnectDevice") {
          const { deviceId } = input;
          if (!admin(session))
            return refuse("Only an Admin can do this.");
          const peers = [...ready].filter(
            ([, user]) => user.kind === "interface" && user.id === deviceId,
          );
          if (state.auth ? !state.auth.disconnect(deviceId) : !peers.length)
            return refuse("That device is no longer connected.");
          for (const [peer] of peers) detach(peer, session);
          accept();
          for (const [peer] of peers) peer.close(4001, "Disconnected by Admin");
          return;
        }
        if (api.isKeyRequest(input)) {
          if (!state.auth || !admin(session))
            return refuse("Sign in as an Admin to manage keys.");
          const reply = state.auth.keys(input, state.revoked);
          if (input.type === "revokeKey" && reply.type === "accepted") {
            for (const [peer, user] of ready) {
              if (user.kind !== "interface" && !state.auth.hasRegistration(user.id)) {
                detach(peer, session);
                peer.close(4001, "Key revoked");
              }
            }
          }
          return send(socket, reply);
        }
        if (api.isAccountRequest(input)) {
          if (
            !state.auth ||
            session.kind !== "interface" ||
            (input.type !== "changePassword" && session.role !== "admin")
          )
            return refuse(input.type === "changePassword"
              ? "Sign in to change your password."
              : "Sign in as an Admin to manage accounts.");
          const reason = state.auth.change(session, input);
          if (reason) return refuse(reason);
          accept();
          closeRevoked();
          return;
        }
        if (input.type !== "endRun") {
          const reply = state.request(session, input);
          if (input.type === "selectArea" && reply.type === "accepted") prepare(input.outline);
          return send(socket, reply);
        }
        if (!admin(session))
          return refuse("Only an Admin can do this.");
        if (input.run !== state.run)
          return refuse("That Run has ended.");
        return endRun(session, false, accept);
      } else if (isObject(input) && api.isRequestId(input.requestId)) {
        const reason = api.invalidRequest(
          input,
          session.kind === "interface" || input.type === "command",
        );
        if (input.type === "command" && api.isTargetAsset(input.assetId)) {
          const action = attemptedAction(input.action);
          if (action)
            state.refusedCommand(
              session,
              input.assetId,
              action,
              reason,
              input.doItNow === true ? true : undefined,
            );
        }
        send(socket, { type: "refused", requestId: input.requestId, reason });
      } else socket.close(1008);
    });
  });
  const host = mode === "normal" && options.listenOnNetwork ? "0.0.0.0" : "127.0.0.1";
  server.listen(options.port ?? 0, host);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected TCP address");
  const url = "https://127.0.0.1:" + address.port;
  return {
    url,
    reloadCertificate(tls: Pick<Options, "cert" | "key">) {
      server.setSecureContext(tls);
    },
    recover(request: Api["CreateAccountRequest"] | Api["ResetPasswordRequest"]) {
      if (!state.auth) throw Error("Expected normal mode");
      const reason = state.auth.change({}, request);
      closeRevoked();
      return reason;
    },
    inspectRun() {
      if (closing) throw Error("Core has no active Run connection");
      return state.inspectRun();
    },
    async endRun(run: string, { stop = false } = {}) {
      if (closing || run !== state.run) throw Error("Run no longer active");
      await endRun("local", stop);
    },
    close() {
      return (closing ??= shutdown(false));
    },
  };
}

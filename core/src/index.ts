import { openMaps } from "./maps/index.js";
import { Readable } from "node:stream";
import type { HeightAt } from "./regions.js";
import { performance } from "node:perf_hooks";
import { statfsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer } from "node:https";
import { once } from "node:events";
import { controlDenied, openRun } from "./run.js";
import { WebSocketServer, WebSocket } from "ws";
import {
  version,
  isActivity,
  isSetMapProviders,
  isMapProvidersReply,
  isMapInfo,
  isMapProviders,
  isGroundHeight,
  isUpload,
  isUploadReply,
  isJobResults,
  isJobResultsReply,
  isReplaceJobResults,
  isFeatureHistory,
  isTrail,
  isSightingHistory,
  isLogin,
  isSignedIn,
  isLiveTicket,
  isWorkHistory,
  isTargetAsset,
  isAttemptedAction,
  isAssetState,
  isInstant,
  isConnect,
  isHeartbeat,
  isRequestId,
  invalidRequest,
  isRequest,
  isAccountRequest,
  isKeyRequest,
  isServerMessage,
  type Api,
} from "@atlas-field-systems/api";

// Preserve recognizable Command inputs without copying arbitrary request fields into history.
function attemptedAction(input: unknown) {
  if (!input || typeof input !== "object" || !("command" in input)) return;
  const action = {
    command: input.command,
    altitude: "altitude" in input ? input.altitude : undefined,
    position:
      "position" in input && input.position && typeof input.position === "object"
        ? {
            latitude: "latitude" in input.position ? input.position.latitude : undefined,
            longitude: "longitude" in input.position ? input.position.longitude : undefined,
            altitude: "altitude" in input.position ? input.position.altitude : undefined,
          }
        : undefined,
  };
  if (isAttemptedAction(action)) return action;
  const name = { command: input.command };
  if (isAttemptedAction(name)) return name;
}

function activitySummary(event: Api["ActivityEvent"]): Api["ActivityEvent"] {
  if (event.type !== "management") return event;
  const { source, actor, decidedAt, gatewayId, action, outcome } = event;
  return {
    type: "managementSummary",
    source,
    actor,
    decidedAt,
    gatewayId,
    operation: action.type,
    target: action.target,
    status: outcome.status,
  };
}

function operationalFeature(feature: Api["FeatureRecord"]): Api["OperationalFeature"] {
  const { id } = feature;
  const createdAt = "attribution" in feature ? feature.attribution.createdAt : feature.createdAt;
  if ("deletedAt" in feature) return { id, createdAt, deletedAt: feature.deletedAt };
  const { label, colour, geometry, note } = feature;
  return { id, createdAt, label, colour, geometry, note };
}

function operationalTask(task: Api["TaskRecord"]): Api["OperationalTask"] {
  return {
    id: task.id,
    assetId: task.assetId,
    action: task.action,
    execution: task.execution,
    cancellation: task.cancellation && {
      requestedAt: task.cancellation.requestedAt,
      confirmedAt: task.cancellation.confirmedAt,
      confirmedBy: task.cancellation.confirmedBy,
    },
    createdAt: "attribution" in task ? task.attribution.createdAt : task.createdAt,
  };
}
function operationalAsset(asset: Api["AssetRecord"]): Api["AssetRecord"] {
  const {
    id,
    name,
    description,
    contact,
    catchingUp,
    availability,
    requestedSettings,
    reports,
    wantedQueue,
    queue,
    running,
    routeOriginSince,
    staleWork,
  } = asset;
  return {
    id,
    name,
    description,
    contact,
    catchingUp,
    availability,
    requestedSettings,
    reports,
    wantedQueue,
    queue,
    running,
    routeOriginSince,
    staleWork,
  };
}
function operationalDecision(decision: Api["WorkDecision"]): Api["WorkDecision"] {
  switch (decision.type) {
    case "handedOff":
    case "confirmedUnsent": {
      const { type, receivedAt, gatewayId, taskId } = decision;
      return { type, receivedAt, gatewayId, taskId };
    }
    case "queue": {
      const { type, receivedAt, gatewayId, queue } = decision;
      return { type, receivedAt, gatewayId, queue };
    }
    case "task": {
      const { type, receivedAt, gatewayId, update } = decision;
      return { type, receivedAt, gatewayId, update };
    }
    case "cancelRequested": {
      const { type, decidedAt, targets } = decision;
      return { type, decidedAt, targets };
    }
    case "reordered": {
      const { type, decidedAt, wantedQueue } = decision;
      return { type, decidedAt, wantedQueue };
    }
    case "refused": {
      const { type, decidedAt, action, reason, doItNow } = decision;
      return {
        type,
        decidedAt,
        action,
        reason: reason === controlDenied ? "Permission denied" : reason,
        doItNow,
      };
    }
    case "accepted": {
      const { type, decidedAt, targets, task } = decision;
      return { type, decidedAt, targets, task: operationalTask(task) };
    }
  }
}
function view(
  session: Api["Session"],
  records: Api["Records"],
  assetSource: (id: string) => string | undefined,
): Api["Records"] {
  if (session.kind === "interface" && session.role === "admin") return records;
  const gateways = records.gateways.map((gateway) => {
    const { id, name, assetIds, contact, health } = gateway;
    const shared = { id, name, assetIds, contact };
    if (!("fieldlink" in gateway)) return { ...shared, health };
    const { type, diagnostics } = gateway.fieldlink;
    return { ...shared, health: gateway.health, fieldlink: { type, diagnostics } };
  });
  if (session.kind !== "gateway")
    return {
      ...records,
      gateways,
      pluginControls:
        session.kind === "plugin"
          ? records.pluginControls?.filter((p) => p.pluginId === session.id)
          : undefined,
    };
  return {
    gateways,
    area: records.area,
    plugins: records.plugins,
    jobs: records.jobs?.map((job) => {
      const { id, pluginId, type, target, options, execution, answer, resultCount, stale } = job;
      const createdAt = "attribution" in job ? job.attribution.createdAt : job.createdAt;
      return {
        id,
        pluginId,
        type,
        target,
        options,
        execution,
        answer,
        resultCount,
        stale,
        createdAt,
      };
    }),
    observations: records.observations,
    objects: records.objects?.map((file) => {
      const { id } = file;
      const createdAt = "attribution" in file ? file.attribution.createdAt : file.createdAt;
      const shared = { id, createdAt, assetId: assetSource(id) };
      if ("deletedAt" in file) return { ...shared, deletedAt: file.deletedAt };
      return { ...shared, name: file.name, note: file.note };
    }),
    features: records.features?.map(operationalFeature),
    assets: records.assets.map(operationalAsset),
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
    if (!isServerMessage(message)) throw Error("Invalid Core message");
    socket.send(JSON.stringify(message));
  }
  const clock = options.now ?? (() => new Date());
  function broadcast(records: Api["Records"], lateReport?: Api["LateReport"]) {
    for (const [socket, session] of ready) {
      if (socket.readyState !== socket.OPEN) continue;
      if (session.kind === "gateway") {
        if (
          !lateReport &&
          !records.area &&
          !records.assets.length &&
          !records.gateways.length &&
          !records.plugins?.length &&
          !records.jobs?.length &&
          !records.observations?.length &&
          !records.objects?.length &&
          !records.features?.length &&
          !records.tasks?.length
        )
          continue;
        state.recordDispatch(session.id, records);
      }
      const activityCount = session.kind === "interface" ? state.activityCount : undefined;
      send(socket, {
        type: "update",
        records: view(session, records, state.assetSource),
        lateReport,
        activityCount,
      });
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
    const [path, query] = (req.url ?? "").split("?");
    const origin = req.headers.origin;
    if (!allowed(origin)) return res.writeHead(403).end();
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS")
        return res
          .writeHead(204, {
            "Access-Control-Allow-Methods": "GET, POST",
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
          })
          .end();
    }
    const authorization = req.headers.authorization ?? "";
    res.setHeader("Cache-Control", "no-store");
    if (state.auth && req.method === "POST" && path === "/login") {
      const current = state.auth;
      let body = "";
      req.setEncoding("utf8");
      try {
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 16384) return res.writeHead(413).end();
        }
        const input: unknown = JSON.parse(body);
        if (!isLogin(input)) return res.writeHead(400).end();
        const result = await current.login(input);
        if (!result) return res.writeHead(401).end();
        if (!isSignedIn(result)) return res.writeHead(500).end();
        return res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(result));
      } catch {
        return res.writeHead(400).end();
      }
    }
    const mapsPath = "/runs/" + state.run + "/maps";
    if (req.method === "POST" && path === mapsPath + "/providers") {
      const peer = uploadTokens.get(authorization);
      if (!peer) return res.writeHead(401).end();
      const input: unknown = await new Response(Readable.toWeb(req) as ReadableStream)
        .json()
        .catch(() => null);
      if (
        !input ||
        typeof input !== "object" ||
        !("requestId" in input) ||
        !isRequestId(input.requestId)
      )
        return res.writeHead(400).end();
      const actor = ready.get(peer);
      if (!actor || peer.readyState !== WebSocket.OPEN) return res.writeHead(401).end();
      const { requestId } = input;
      const refuse = (reason: string) => ({ type: "refused", requestId, reason });
      try {
        let reply;
        if (
          actor.kind !== "interface" ||
          actor.role !== "admin" ||
          (state.auth && !state.auth.active(actor.id))
        )
          reply = refuse("Only an Admin can do this.");
        else if (!isSetMapProviders(input))
          reply = refuse("Choose a map provider and a terrain provider from the list.");
        else {
          const providers = maps.select(input.selection);
          state.providersSelected(actor, providers);
          reply = { type: "accepted", requestId, providers };
        }
        if (!isMapProvidersReply(reply)) return res.writeHead(500).end();
        return res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(reply));
      } catch {
        return res.writeHead(500).end();
      }
    }
    const resultsPath = /^\/runs\/([^/]+)\/jobs\/(J[0-9]+)\/results$/.exec(path);
    if (req.method === "POST" && resultsPath?.[1] === state.run) {
      const peer = uploadTokens.get(authorization);
      if (!peer) return res.writeHead(401).end();
      const input: unknown = await new Response(Readable.toWeb(req) as ReadableStream)
        .json()
        .catch(() => null);
      if (
        !input ||
        typeof input !== "object" ||
        !("requestId" in input) ||
        !isRequestId(input.requestId)
      )
        return res.writeHead(400).end();
      const actor = ready.get(peer);
      if (!actor || peer.readyState !== WebSocket.OPEN) return res.writeHead(401).end();
      const reply = isReplaceJobResults(input)
        ? state.replaceJobResults(actor, resultsPath[2], input)
        : {
            type: "refused",
            requestId: input.requestId,
            reason: "Check the Job results before sending them again.",
          };
      if (!isJobResultsReply(reply)) return res.writeHead(500).end();
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
    }
    if (req.method === "POST" && path === "/runs/" + state.run + "/objects") {
      const peer = uploadTokens.get(authorization);
      if (!peer || !ready.has(peer)) return res.writeHead(401).end();
      let input: unknown;
      let bytes: Uint8Array;
      try {
        const form = await new Response(Readable.toWeb(req) as ReadableStream, {
          headers: { "Content-Type": req.headers["content-type"] ?? "" },
        }).formData();
        input = JSON.parse(String(form.get("metadata")));
        const file = form.get("content");
        if (!isUpload(input) || !(file instanceof Blob)) return res.writeHead(400).end();
        bytes = await file.bytes();
      } catch {
        return res.writeHead(400).end();
      }
      const actor = ready.get(peer);
      if (!actor || peer.readyState !== WebSocket.OPEN) return res.writeHead(401).end();
      const reply = state.upload(actor, input, bytes);
      if (!isUploadReply(reply)) return res.writeHead(500).end();
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
    }
    const signedIn = state.auth?.authenticated(authorization);
    const peer = historyTokens.get(authorization);
    const reader = peer?.readyState === WebSocket.OPEN ? ready.get(peer) : undefined;
    if (
      state.auth &&
      !signedIn &&
      !(
        req.method === "GET" &&
        (reader?.kind === "plugin" ||
          (authorization.startsWith("Bearer ") &&
            state.auth.program("gateway", authorization.slice(7))))
      )
    )
      return res.writeHead(401).end();
    if (state.auth && req.method === "POST" && path === "/logout") {
      state.auth.logout(authorization);
      closeRevoked();
      return res.writeHead(204).end();
    }
    if (req.method === "POST" && path === "/ticket") {
      // An open Run cannot renew a session from the previous normal Run.
      if (!state.auth) return res.writeHead(401).end();
      const result = state.auth.issue(authorization);
      if (!isLiveTicket(result)) return res.writeHead(500).end();
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    }
    if (req.method === "GET" && path === mapsPath) {
      const info = maps.info;
      if (!isMapInfo(info)) return res.writeHead(500).end();
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(info));
    }
    if (req.method === "GET" && path === mapsPath + "/providers") {
      if (signedIn?.role !== "admin" && !(reader?.kind === "interface" && reader.role === "admin"))
        return res.writeHead(403).end();
      const providers = maps.providers();
      if (!isMapProviders(providers)) return res.writeHead(500).end();
      return res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(providers));
    }
    if (req.method === "GET" && path.startsWith(mapsPath + "/")) {
      if (path === mapsPath + "/height") {
        const params = new URLSearchParams(query);
        const latitude = Number(params.get("latitude")?.trim() || NaN),
          longitude = Number(params.get("longitude")?.trim() || NaN);
        if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180))
          return res.writeHead(400).end();
        try {
          const height = await heightAt({ latitude, longitude });
          if (!isGroundHeight({ height })) return res.writeHead(503).end();
          return res
            .writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify({ height }));
        } catch {
          return res.writeHead(503).end();
        }
      }
      const match = /^(tiles|terrain)\/(\d+)\/(\d+)\/(\d+)$/.exec(path.slice(mapsPath.length + 1));
      if (!match) return res.writeHead(400).end();
      const [z, x, y] = match.slice(2).map(Number);
      const kind = match[1] === "tiles" ? "tiles" : "terrain";
      if (z > maps.info[kind].maxZoom || x >= 2 ** z || y >= 2 ** z)
        return res.writeHead(400).end();
      try {
        const bytes = await (kind === "tiles" ? maps.vectorTile : maps.terrainTile)(z, x, y);
        if (bytes === undefined) return res.writeHead(404).end();
        return res
          .writeHead(200, {
            "Content-Type": kind === "terrain" ? "image/png" : "application/vnd.mapbox-vector-tile",
          })
          .end(bytes);
      } catch {
        return res.writeHead(503).end();
      }
    }
    const full = signedIn || reader;
    if (req.method === "GET" && path === "/runs/" + state.run + "/activity") {
      if (!signedIn && reader?.kind !== "interface") return res.writeHead(403).end();
      const range = new URLSearchParams(query);
      const after = Number(range.get("after") ?? 0);
      const through = Number(range.get("through") ?? state.activityCount);
      if (
        !Number.isSafeInteger(after) ||
        !Number.isSafeInteger(through) ||
        after < 0 ||
        through < after ||
        through > state.activityCount
      )
        return res.writeHead(400).end();
      const events = state.activity(after, through);
      const body = {
        run: state.run,
        events: signedIn && signedIn.role !== "admin" ? events.map(activitySummary) : events,
      };
      if (!isActivity(body)) return res.writeHead(500).end();
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    }
    if (req.method === "GET" && resultsPath?.[1] === state.run) {
      const jobId = resultsPath[2];
      const results = state.jobResults(jobId);
      if (!results) return res.writeHead(404).end();
      const body = { run: state.run, jobId, results };
      if (!isJobResults(body)) return res.writeHead(500).end();
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    }
    const filePath = /^\/runs\/([^/]+)\/objects\/(F[0-9]+)$/.exec(path);
    if (req.method === "GET" && filePath?.[1] === state.run) {
      const bytes = state.download(filePath[2]);
      if (!bytes) return res.writeHead(404).end();
      return res
        .writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "attachment",
        })
        .end(bytes);
    }
    const featurePath = /^\/runs\/([^/]+)\/features\/(M[0-9]+)$/.exec(path);
    if (req.method === "GET" && featurePath?.[1] === state.run) {
      const featureId = featurePath[2];
      const events = state.featureHistory(featureId);
      if (!events) return res.writeHead(404).end();
      const body = {
        run: state.run,
        featureId,
        events: full
          ? events
          : events.map(({ type, decidedAt, feature }) => ({
              type,
              decidedAt,
              feature: operationalFeature(feature),
            })),
      };
      if (!isFeatureHistory(body)) return res.writeHead(500).end();
      return res
        .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
        .end(JSON.stringify(body));
    }
    const threadPath = /^\/runs\/([^/]+)\/observations\/([AP][0-9]+)\/([1-9][0-9]*)$/.exec(path);
    if (req.method === "GET" && threadPath?.[1] === state.run) {
      const sourceId = threadPath[2];
      const thread = Number(threadPath[3]);
      const sightings = state.sightings(sourceId, thread);
      if (!sightings) return res.writeHead(404).end();
      const body = { run: state.run, sourceId, thread, sightings };
      if (!isSightingHistory(body)) return res.writeHead(500).end();
      return res
        .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
        .end(JSON.stringify(body));
    }
    const match = /^\/runs\/([^/]+)\/assets\/(A[0-9]+)\/(trail|state|work)$/.exec(path);
    if (req.method !== "GET" || match?.[1] !== state.run) return res.writeHead(404).end();
    const [, , assetId, resource] = match;
    const at = new URLSearchParams(query).get("at");
    if (resource === "state" && !isInstant(at)) return res.writeHead(400).end();
    let body;
    if (resource === "work") {
      const decisions = state.workHistory(assetId);
      if (!decisions) return res.writeHead(404).end();

      body = {
        run: state.run,
        assetId,
        decisions: full ? decisions : decisions.map(operationalDecision),
      };
      if (!isWorkHistory(body)) return res.writeHead(500).end();
    } else if (resource === "state") {
      const past = state.assetAt(assetId, at!);
      if (!past) return res.writeHead(404).end();
      body = full
        ? past
        : {
            run: past.run,
            at: past.at,
            asset: operationalAsset(past.asset),
            tasks: past.tasks?.map(operationalTask),
          };
      if (!isAssetState(body)) return res.writeHead(500).end();
    } else {
      body = state.trail(assetId);
      if (!body) return res.writeHead(404).end();
      if (!isTrail(body)) return res.writeHead(500).end();
    }
    res
      .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      .end(JSON.stringify(body));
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
    socket.on("message", (bytes, binary) => {
      if (socket.readyState !== socket.OPEN) return;
      if (binary) return socket.close(1003);
      let input;
      try {
        input = JSON.parse(bytes.toString());
      } catch {
        return socket.close(1007);
      }
      if (!session) {
        if (input?.version !== version) {
          send(socket, { type: "versionMismatch", version });
          return socket.close(1008);
        }
        if (!isConnect(input)) return socket.close(1008);
        let identity: Parameters<typeof state.identify>[0];
        let keyId: string | undefined;
        if ("key" in input) {
          const key = state.auth?.program(input.kind, input.key);
          if (!key) return socket.close(4001, "Invalid program key");
          keyId = key.id;
          const registrationId =
            key.run === state.run ? (key.registrationId ?? undefined) : undefined;
          identity =
            input.kind === "plugin"
              ? {
                  kind: "plugin",
                  name: input.name,
                  pluginId: registrationId,
                  keyId,
                  pluginJobTypes: input.pluginJobTypes,
                }
              : {
                  type: "connect",
                  version,
                  kind: "gateway",
                  name: input.name,
                  gatewayId: registrationId,
                };
        } else if (state.auth) {
          if (!("ticket" in input)) return socket.close(4001, "Sign in required");
          const user = state.auth.consume(input.ticket);
          if (!user) return socket.close(4001, "Invalid live ticket");
          identity = { kind: "interface", name: input.name, ...user };
        } else {
          if ("ticket" in input) return socket.close(4001, "Open Run");
          identity =
            input.kind !== "interface"
              ? input
              : { kind: "interface", name: input.name, id: input.deviceId, role: "admin" };
        }
        const result = state.identify(identity);
        if (result === "invalid") return socket.close(1008, "Invalid Plugin Job declaration");
        if (result === "busy") return socket.close(4009, "Program still connected");
        if (result === "unknown") return socket.close(4004, "Unknown Gateway");
        session = result;
        if (keyId && session.kind === "gateway") state.auth!.bind(keyId, state.run, session.id);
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
          version,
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
      } else if (isHeartbeat(input)) {
        silence.refresh();
        state.heartbeat(session);
      } else if (isRequest(input)) {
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
          const { requestId } = input;
          if (session.kind !== "interface")
            return send(socket, { type: "refused", requestId, reason: "Interface required" });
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
          const { requestId, deviceId } = input;
          if (session.kind !== "interface" || session.role !== "admin")
            return send(socket, {
              type: "refused",
              requestId,
              reason: "Only an Admin can do this.",
            });
          const peers = [...ready].filter(
            ([, user]) => user.kind === "interface" && user.id === deviceId,
          );
          if (state.auth ? !state.auth.disconnect(deviceId) : !peers.length)
            return send(socket, {
              type: "refused",
              requestId,
              reason: "That device is no longer connected.",
            });
          for (const [peer] of peers) detach(peer, session);
          send(socket, { type: "accepted", requestId });
          for (const [peer] of peers) peer.close(4001, "Disconnected by Admin");
          return;
        }
        if (isKeyRequest(input)) {
          if (!state.auth || session.kind !== "interface" || session.role !== "admin")
            return send(socket, {
              type: "refused",
              requestId: input.requestId,
              reason: "Sign in as an Admin to manage keys.",
            });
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
        if (isAccountRequest(input)) {
          const { requestId } = input;
          if (
            !state.auth ||
            session.kind !== "interface" ||
            (input.type !== "changePassword" && session.role !== "admin")
          )
            return send(socket, {
              type: "refused",
              requestId,
              reason:
                input.type === "changePassword"
                  ? "Sign in to change your password."
                  : "Sign in as an Admin to manage accounts.",
            });
          const reason = state.auth.change(session, input);
          if (reason) return send(socket, { type: "refused", requestId, reason });
          send(socket, { type: "accepted", requestId });
          closeRevoked();
          return;
        }
        if (input.type !== "endRun") {
          const reply = state.request(session, input);
          if (input.type === "selectArea" && reply.type === "accepted") prepare(input.outline);
          return send(socket, reply);
        }
        const { requestId } = input;
        if (session.kind !== "interface" || session.role !== "admin")
          return send(socket, { type: "refused", requestId, reason: "Only an Admin can do this." });
        if (input.run !== state.run)
          return send(socket, { type: "refused", requestId, reason: "That Run has ended." });
        endRun(session, false, () => send(socket, { type: "accepted", requestId }));
      } else if (isRequestId(input?.requestId)) {
        const reason = invalidRequest(
          input,
          session.kind === "interface" || input.type === "command",
        );
        if (input.type === "command" && isTargetAsset(input.assetId)) {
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

import assert from "node:assert/strict";
import { z } from "zod";
import { execFileSync, fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { get, type IncomingMessage } from "node:http";
import { createServer, connect, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { setDefaultCACertificates } from "node:tls";
import { startCore } from "@atlas-field-systems/core";
import { connect as observe } from "@atlas-field-systems/client";
import { Network } from "../network.ts";
import { forwarded, resetWork, type AtRover, type Desk, type Gateway, type Rover, type RoverMessage, type RoverInput, type Setup } from "../model.ts";
import type { RoverStart } from "../rover/devices.ts";
import type { Command, Message, Options, Request } from "./field.ts";

const [home, data, origin, parentNet] = z.tuple([z.string(), z.string(), z.string(), z.string()]).parse(process.argv.slice(2));
const initial = await new Promise<{ setup: Setup; options?: Options }>(resolve => process.once("message", resolve));
const { setup, options } = initial;
const host = "127.0.0.1";
const network = new Network(parentNet);
const cli = join(import.meta.dirname, "../../../gateway/dist/cli/index.js");
const cert = readFileSync(join(home, "cert"), "utf8");
setDefaultCACertificates([cert]);

function send(message: Message) {
  if (process.connected) process.send!(message);
}

async function mapFetch(url: string) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get({ socketPath: join(home, "maps"), path: "/" + encodeURIComponent(url) }, resolve).on("error", reject);
  });
  const body = Readable.toWeb(response);
  assert(body instanceof ReadableStream);
  return new Response(body, {
    status: response.statusCode,
    headers: { "content-type": response.headers["content-type"] ?? "" },
  });
}

function boot() {
  return startCore({ data, cert, key: readFileSync(join(home, "key")), mapFetch,
    interfaces: [origin, ...options?.screens ?? []],
    mode: options?.initialAdmin ? "normal" : "open", initialAdmin: options?.initialAdmin });
}
let core = await boot();
let online = true;
const relays = new Set<Socket>();
function forward(socket: Socket) {
  if (!online) return socket.destroy();
  const target = connect({ host, port: Number(new URL(core.url).port) });
  relays.add(target);
  const close = () => {
    relays.delete(target);
    socket.destroy();
    target.destroy();
  };
  for (const end of [socket, target]) end.on("error", close).on("close", close);
  socket.pipe(target).pipe(socket);
}
const bridge = createServer(forward).listen(join(data, "core.sock"));
await once(bridge, "listening");

const operator = (name: string) => observe(core.url, { kind: "interface", name, deviceId: crypto.randomUUID() });
const observer = options ? undefined : await operator("Playground");
type Robot = { ip: string; rover: RoverStart; state: AtRover; child?: ChildProcess };
const rovers = new Map<string, Robot>();
let currentRun = observer?.run;
function publish() {
  if (!observer) return;
  if (currentRun !== observer.run) {
    currentRun = observer.run;
    for (const record of rovers.values()) {
      record.state = resetWork(record.state);
      send({ state: record.state });
      record.child?.send({ run: currentRun } satisfies RoverInput);
    }
  }
  const { assets, gateways, tasks, observations } = observer.current;
  const picture = { assets, gateways, tasks, observations: observations.length ? observations : undefined };
  send({ run: observer.run, core: { status: observer.status(), picture } });
}
observer?.watchPicture(publish);
observer?.watchStatus(publish);
const people = new Map<string, Desk>();
const children = new Set<ChildProcess>();
let patrol: Desk | undefined;
function supervise(child: ChildProcess, label: string) {
  children.add(child);
  child.once("exit", (code, signal) => {
    if (children.delete(child)) throw Error(label + " stopped (" + (signal ?? code) + ")");
  });
}

const gateways = new Map<string, { gateway: Gateway; port: number; child?: ChildProcess; peers: Set<Socket>; attached: boolean }>();
const preloads = options?.wire ? ["--import", options.wire] : [];
function log(source: string, entry: unknown) {
  if (options) send({ log: { source, at: new Date().toISOString(), entry } });
}
async function halt(record: { child?: ChildProcess }) {
  const child = record.child!;
  children.delete(child);
  record.child = undefined;
  const closed = once(child, "close");
  child.kill();
  await closed;
}
const trust = (key: string) => join(data, "gateway-" + key, "trust");
const gatewayEvent = z.discriminatedUnion("event", [
  z.object({ event: z.enum(["listening", "online"]), gatewayId: z.string() }),
  forwarded.extend({ event: z.enum(["forwarded", "confirmed"]), run: z.string() }),
]);
async function addGateway(gateway: Gateway) {
  const peers = new Set<Socket>();
  const relay = createServer(socket => {
    if (!gateways.get(gateway.key)!.attached) return socket.destroy();
    peers.add(socket);
    socket.once("close", () => peers.delete(socket));
    forward(socket);
  }).listen(0, host);
  await once(relay, "listening");
  const address = relay.address();
  if (!address || typeof address === "string") throw Error("Expected a relay port");
  network.gateway(gateway.key, address.port);
  gateways.set(gateway.key, { gateway, port: address.port, peers, attached: true });
  startGateway(gateway.key);
}
function startGateway(key: string) {
  const record = gateways.get(key)!;
  const { gateway, port } = record;
  const dir = join(data, "gateway-" + key);
  mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, [
    ...preloads, ...(options?.gatewayProbe ? ["--import", options.gatewayProbe] : []),
    cli, "start", "--fieldlink", "ip", "--name=" + gateway.name, "--core", `https://${host}:${port}`,
    "--ca", join(home, "cert"), "--trust", trust(gateway.key), "--instance", dir,
  ], { stdio: ["ignore", "pipe", "inherit"] });
  record.child = child;
  supervise(child, gateway.name);
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.startsWith("{")) return;
    const entry: unknown = JSON.parse(line);
    log(key, entry);
    const { data } = gatewayEvent.safeParse(entry);
    if (!data) {
      if (!options && entry && typeof entry === "object" && "reason" in entry && entry.reason) console.error(gateway.name, entry.reason);
    } else if ("gatewayId" in data) send({ gateway: key, gatewayId: data.gatewayId });
    else {
      const { run, event, ...report } = data;
      send({ run, trace: { source: "gateway", gateway: key, ...report } });
    }
  });
}

let response: ((error?: string) => void) | undefined;
function startRover(key: string) {
  const record = rovers.get(key)!;
  const { ip, rover } = record;
  const file = join(data, "rover-" + key);
  if (!existsSync(file)) execFileSync(process.execPath, [cli, "rover-file", "--trust", trust(rover.via), "--id", key, "--out", file]);
  const child = fork(join(import.meta.dirname, "../rover/index.ts"), [file, JSON.stringify(rover)], {
    env: { ...process.env, ATLAS_IP_INTERFACE: ip },
    execArgv: preloads, stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  record.child = child;
  supervise(child, rover.name);
  createInterface({ input: child.stdout! }).on("line", line => {
    if (options) log(key, JSON.parse(line));
    else console.log(line);
  });
  let last = rover.route[0];
  child.on("message", (message: RoverMessage) => {
    if (!("state" in message)) return response!(message.error);
    const state = { ...message.state, enabled: record.state.enabled };
    if (observer && state.assignment?.run !== observer.run) {
      record.state = resetWork(state);
      return send({ state: record.state });
    }
    record.state = state;
    send({ ...message, state });
    const point = message.report?.position;
    if (!observer || rover.type !== "quadcopter" || !point ||
        (point.latitude === last.latitude && point.longitude === last.longitude)) return;
    last = point;
    // The setup supplies launch height. Elsewhere use Atlas terrain, keeping the last reading while offline.
    if (point.latitude === rover.route[0].latitude && point.longitude === rover.route[0].longitude) return;
    void observer.heightAt(point).then(height => {
      if (last === point && child.connected) child.send({ point, height } satisfies RoverInput);
    }, () => {});
  });
}
function addRover(rover: Rover) {
  const state: AtRover = { key: rover.key, enabled: !rover.staged, position: rover.route[0], queue: [], latest: [] };
  rovers.set(rover.key, { ip: network.rover(rover.key), rover, state });
  if (observer) send({ state });
  if (!rover.staged) startRover(rover.key);
}

async function joinOperator(name: string) {
  const client = await operator(name);
  people.set(name, client);
  send({ people: [...people.keys()] });
  client.watchStatus((status) => {
    if (status === "closed") {
      people.delete(name);
      send({ people: [...people.keys()] });
    }
  });
}

async function setPatrol(connected: boolean) {
  if (!connected) return patrol?.close();
  if (patrol) return;
  const client = await observe(core.url, { kind: "plugin", name: "Patrol", installationId: "patrol" });
  patrol = client;
  const id = client.session.id;
  client.watchPicture(() => send({ patrol: { id, allowed: client.mayCommandAssets(id) === true } }));
  client.watchStatus(status => {
    if (status === "closed") {
      patrol = undefined;
      send({ patrol: null });
    }
  });
}

async function apply(id: number, action: Command) {
  switch (action.kind) {
    case "stopCore":
      online = false;
      return core.close();
    case "startCore":
      core = await boot();
      online = true;
      return;
    case "stopGateway":
      return halt(gateways.get(action.key)!);
    case "startGateway":
      return startGateway(action.key);
    case "attach":
    case "detach": {
      const relay = gateways.get(action.key)!;
      relay.attached = action.kind === "attach";
      if (!relay.attached) for (const peer of relay.peers) peer.destroy();
      return;
    }
    case "restart": {
      const record = rovers.get(action.key)!;
      await halt(record);
      record.state = resetWork(record.state);
      return startRover(action.key);
    }
    case "addGateway": return addGateway(action.gateway);
    case "addRover": return addRover(action.rover);
    case "join": return joinOperator(action.name);
    case "leave": {
      const person = people.get(action.name);
      if (!person) throw Error("Unknown operator");
      return person.close();
    }
    case "patrol": return setPatrol(action.connected);
    case "profile": return network.profile(action.profile);
    case "cut": case "restore":
      network.cut(action.link, action.kind === "cut");
      if (observer) send({ cuts: network.cuts });
      return;
    default: return drive(id, action);
  }
}

async function drive(id: number, action: Extract<Command, { rover: string }>) {
  const record = rovers.get(action.rover);
  if (!record) throw Error("Unknown rover");
  const { child, state, rover } = record;
  if (action.kind === "recall") {
    if (state.awaitingReassignment) throw Error("Wait for the rover to register in this Run.");
    if (!patrol) throw Error("Connect Patrol first");
    if (!state.assignment) throw Error("Wait for the Asset to register");
    const reply = await patrol.send({ type: "command", assetId: state.assignment.assetId, action: { command: "return-home" } });
    if (reply.type === "refused") throw Error(reply.reason);
    return;
  }
  if (action.kind === "connect" || action.kind === "disconnect") {
    const enabled = action.kind === "connect";
    if (child) network.disconnect(action.rover, !enabled);
    else if (enabled) startRover(action.rover);
    state.enabled = enabled;
    if (observer) send({ state });
    return;
  }
  if (!child) {
    if (action.kind === "mode") rover.mode = action.mode;
    else if (action.kind === "move") {
      state.position = { ...state.position, ...action.position };
      rover.position = state.position;
      send({ state });
    } else throw Error("Connect this rover first");
    return;
  }
  if (!state.assignment && !state.awaitingReassignment) throw Error("Wait for the rover to register");
  return new Promise<void>((resolve, reject) => {
    response = error => error ? reject(Error(error)) : resolve();
    child.send({ id, action } satisfies RoverInput);
  });
}
async function stop() {
  clearInterval(sampling);
  observer?.close();
  patrol?.close();
  for (const person of people.values()) person.close();
  const exited = Array.from(children, (child) => once(child, "exit"));
  for (const child of children) child.kill();
  children.clear();
  await Promise.all(exited);
  // Under total packet loss even a TLS handshake can outlive the Gateway.
  for (const relay of relays) relay.destroy();
  if (online) await core.close();
  process.exit();
}
for (const gateway of setup.gateways) await addGateway(gateway);
for (const rover of setup.rovers) addRover(rover);
for (const profile of setup.profiles) network.profile(profile);
for (const name of setup.people) await joinOperator(name);
const sampling = setInterval(() => send({ measurements: network.sample() }), 1000);
process.once("disconnect", stop);
process.on("message", async (message: Request | "stop") => {
  if (message === "stop") return stop();
  const { id, action } = message;
  try {
    if (observer && observer.status() !== "live") throw Error("Playground lost Core. Load a setup to reconnect.");
    if (observer && message.run !== observer.run) throw Error("Run changed. Read the current frame first.");
    await apply(id, action);
    send({ id });
  } catch (error) {
    send({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
send({ ready: true });

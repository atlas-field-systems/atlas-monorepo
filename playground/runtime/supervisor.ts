import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { z } from "zod";
import { parseSetup, type RoverStart } from "../setup.ts";
import { execFileSync, fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { get, type IncomingMessage } from "node:http";
import { createServer, connect, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setDefaultCACertificates } from "node:tls";
import { startCore } from "@atlas-field-systems/core";
import { connect as observe } from "@atlas-field-systems/client";
import { Network } from "../network.ts";
import { forwarded, type Desk, type Gateway, type Rover, type RoverMessage, type RoverInput } from "../model.ts";
import type { Command, Message, Request } from "./field.ts";

const [home, data, origin, parentNet] = z.tuple([z.string(), z.string(), z.string(), z.string()]).parse(process.argv.slice(2));
const setup = parseSetup((await once(process, "message"))[0]);
const host = "127.0.0.1";
const network = new Network(parentNet);
const cli = join(import.meta.dirname, "../../gateway/dist/cli/index.js");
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

const core = await startCore({ data, cert, key: readFileSync(join(home, "key")), interfaces: [origin], mapFetch });
const relays = new Set<Socket>();
function forward(socket: Socket) {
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
const observer = await operator("Playground");
const rovers = new Map<string, { ip: string; rover: RoverStart; child?: ChildProcess }>();
let currentRun = observer.run;
function publish() {
  if (currentRun !== observer.run) {
    currentRun = observer.run;
    for (const { child } of rovers.values()) child?.send({ run: currentRun } satisfies RoverInput);
  }
  const { assets, gateways, tasks, observations } = observer.picture();
  send({ run: observer.run, core: { status: observer.status(), picture: { assets, gateways, tasks, observations } } });
}
observer.watchPicture(publish);
observer.watchStatus(publish);
const people = new Map<string, Desk>();
const children = new Set<ChildProcess>();
let patrol: Desk | undefined;
const joined = new Map<string, string>();
function supervise(child: ChildProcess, label: string) {
  children.add(child);
  child.once("exit", (code, signal) => {
    if (children.delete(child)) throw Error(label + " stopped (" + (signal ?? code) + ")");
  });
}

const trust = (key: string) => join(data, "gateway-" + key, "trust");
const log = z.discriminatedUnion("event", [
  z.object({ event: z.enum(["listening", "online"]), gatewayId: z.string() }),
  forwarded.extend({ event: z.enum(["forwarded", "confirmed"]), run: z.string() }),
]);
async function addGateway(gateway: Gateway) {
  const relay = createServer(forward).listen(0, host);
  await once(relay, "listening");
  const address = relay.address();
  if (!address || typeof address === "string") throw Error("Expected a relay port");
  network.gateway(gateway.key, address.port);
  const dir = join(data, "gateway-" + gateway.key);
  mkdirSync(dir);
  const child = spawn(
    process.execPath,
    [
      cli,
      "start",
      "--fieldlink",
      "ip",
      "--name=" + gateway.name,
      "--core",
      "https://" + host + ":" + address.port,
      "--ca",
      join(home, "cert"),
      "--trust",
      trust(gateway.key),
      "--instance",
      dir,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  supervise(child, gateway.name);
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.startsWith("{")) return;
    const entry: unknown = JSON.parse(line);
    const { data } = log.safeParse(entry);
    if (!data) {
      if (entry && typeof entry === "object" && "reason" in entry && entry.reason) console.error(gateway.name, entry.reason);
    } else if ("gatewayId" in data) send({ gateway: gateway.key, gatewayId: data.gatewayId });
    else {
      const { event, run, ...report } = data;
      send({ run, trace: { source: "gateway", gateway: gateway.key, ...report } });
    }
  });
}

let response: ((error?: string) => void) | undefined;
function startRover(key: string) {
  const record = rovers.get(key)!;
  const { ip, rover } = record;
  const file = join(data, "rover-" + key);
  execFileSync(process.execPath, [cli, "rover-file", "--trust", trust(rover.via), "--id", key, "--out", file]);
  const child = fork(join(import.meta.dirname, "../rover/index.ts"), [file, JSON.stringify(rover)], {
    env: { ...process.env, ATLAS_IP_INTERFACE: ip },
  });
  record.child = child;
  supervise(child, rover.name);
  let last = rover.route[0];
  child.on("message", (message: RoverMessage) => {
    if ("state" in message) {
      if (message.state.assignment) joined.set(key, message.state.assignment.assetId);
      send(message);
      const point = message.report?.position;
      if (rover.type === "quadcopter" && point &&
          (point.latitude !== last.latitude || point.longitude !== last.longitude)) {
        last = point;
        // The launch height is supplied by the setup. Elsewhere use the same terrain as Atlas.
        if (point.latitude === rover.route[0].latitude && point.longitude === rover.route[0].longitude) return;
        void observer.heightAt(point).then(height => {
          if (last === point && child.connected) child.send({ point, height } satisfies RoverInput);
        }, () => {}); // Offline maps leave the last ground reading in effect.
      }
    } else response!(message.error);
  });
}
function addRover(rover: Rover) {
  rovers.set(rover.key, { ip: network.rover(rover.key), rover });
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
  if (!connected) {
    patrol?.close();
    patrol = undefined;
    send({ patrol: null });
    return;
  }
  if (patrol) return;
  const client = await observe(core.url, { kind: "plugin", name: "Patrol", installationId: "patrol" });
  patrol = client;
  client.watchPicture(() => {
    const id = client.session.id;
    send({ patrol: { id, allowed: client.mayCommandAssets(id) === true } });
  });
  client.watchStatus(status => {
    if (status === "closed" && client === patrol) {
      patrol = undefined;
      send({ patrol: null });
    }
  });
}

async function apply(id: number, action: Command) {
  switch (action.kind) {
    case "addGateway":
      return addGateway(action.gateway);
    case "addRover":
      return addRover(action.rover);
    case "join":
      return joinOperator(action.name);
    case "leave":
      if (!people.has(action.name)) throw Error("Unknown operator");
      people.get(action.name)!.close();
      return;
    case "patrol":
      return setPatrol(action.connected);
    case "recall": {
      if (!patrol) throw Error("Connect Patrol first");
      const assetId = joined.get(action.rover);
      if (!assetId) throw Error("Wait for the Asset to register");
      const reply = await patrol.request({
        type: "command", requestId: crypto.randomUUID(), assetId, action: { command: "return-home" },
      });
      if (reply.type === "refused") throw Error(reply.reason);
      return;
    }
    case "profile":
      return network.profile(action.profile);
    case "cut":
    case "restore":
      return network.cut(action.link, action.kind === "cut");
    case "connect":
    case "disconnect": {
      const record = rovers.get(action.rover)!;
      if (record.child) network.disconnect(action.rover, action.kind === "disconnect");
      else if (action.kind === "connect") startRover(action.rover);
      return;
    }
    default: {
      const { child, rover } = rovers.get(action.rover)!;
      if (!child) {
        if (action.kind === "mode") rover.mode = action.mode;
        else if (action.kind === "move") rover.position = { ...(rover.position ?? rover.route[0]), ...action.position };
        else throw Error("Connect this rover first");
        return;
      }
      if (!joined.has(action.rover)) throw Error("Wait for the rover to register");
      return new Promise<void>((resolve, reject) => {
        response = (error) => (error ? reject(Error(error)) : resolve());
        child.send({ id, action } satisfies RoverInput);
      });
    }
  }
}
async function stop() {
  clearInterval(sampling);
  observer.close();
  patrol?.close();
  for (const person of people.values()) person.close();
  const exited = Array.from(children, (child) => once(child, "exit"));
  for (const child of children) child.kill();
  children.clear();
  await Promise.all(exited);
  // Under total packet loss even a TLS handshake can outlive the Gateway.
  for (const relay of relays) relay.destroy();
  await core.close();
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
    if (observer.status() !== "live") throw Error("Playground lost Core. Load a setup to reconnect.");
    if (message.run !== observer.run) throw Error("Run changed. Read the current frame first.");
    await apply(id, action);
    send({ id });
  } catch (error) {
    send({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
send({ ready: true });

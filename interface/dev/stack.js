// Runs the whole development setup in one process group. Core, two Gateways, the fleet and the page.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { request } from "node:https";
import { connect as tlsConnect } from "node:tls";
import { homedir } from "node:os";
import { extname, join, normalize } from "node:path";
import { startCore } from "../../core/dist/index.js";

const { ATLAS_ORIGIN: origin, ATLAS_PORT: port = "4180", ATLAS_FRONT: front = "4181" } = process.env;
const here = import.meta.dirname;
const root = join(here, "../..");
const page = join(here, "../dist");
const home = join(homedir(), ".cache/atlas-interface");
const data = join(home, "core");
const field = join(home, "field");
mkdirSync(data, { recursive: true });
rmSync(field, { recursive: true, force: true });
mkdirSync(field, { recursive: true });

const cert = join(home, "cert.pem");
const key = join(home, "key.pem");
if (!existsSync(cert)) {
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "3650",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" });
}
const ca = readFileSync(cert, "utf8");
const core = await startCore({ data, cert: ca, key: readFileSync(key), interfaces: [origin] });
await core.endRun(core.inspectRun().run);
let started = Date.now();
console.log("Core", core.url);

const env = { ...process.env, ATLAS_IP_INTERFACE: "127.0.0.1" };
const cli = join(root, "gateway/dist/cli/index.js");
const gateways = { North: ["Scout", "Mule", "Pilot", "Osprey", "Drover"], Ridge: ["Lookout", "Spotter", "Sentry", "Listener"] };
const trustOf = gateway => join(field, gateway + ".trust");
for (const [gateway, vehicles] of Object.entries(gateways))
  for (const name of vehicles)
    execFileSync(process.execPath, [cli, "rover-file", "--trust", trustOf(gateway), "--id", name.toLowerCase(), "--out", join(field, name + ".rover")], { env });

function run(label, ...args) {
  const child = spawn(process.execPath, args, { env, stdio: ["ignore", "ignore", "inherit"] });
  child.on("exit", code => console.log(label, "exited", code));
  return child;
}
for (const name of Object.keys(gateways)) run(name, cli, "start", "--fieldlink", "ip", "--core", core.url, "--ca", cert, "--name", name, "--trust", trustOf(name));
run("Field", join(here, "field.js"), field, data);
const client = (script, ...args) => spawn(process.execPath, [join(here, script), core.url, ...args], { env: { ...env, NODE_EXTRA_CA_CERTS: cert }, stdio: "inherit" });
const plan = () => client("features.js");
plan();
client("feeds.js");
client("display.js");
client("drop.js", "http://127.0.0.1:" + port, front);
let drover = run("Drover", join(here, "field.js"), field, data, "Drover");

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".json": "application/json" };
const target = new URL(core.url);
const viewers = new Set();
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, origin);
  if (pathname.startsWith("/runs/")) {
    const relay = request({ host: target.hostname, port: target.port, ca, method: req.method, path: req.url, headers: { ...req.headers, host: target.host } }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    relay.on("error", () => res.destroy());
    req.pipe(relay);
    return;
  }
  const file = join(page, normalize(pathname === "/" ? "/index.html" : pathname));
  if (!existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    "Cache-Control": pathname.startsWith("/assets/") ? "max-age=31536000, immutable" : "no-cache",
  });
  res.end(readFileSync(file));
});
server.on("upgrade", (req, socket, head) => {
  const relay = tlsConnect({ host: target.hostname, port: Number(target.port), ca }, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(req.rawHeaders[i] + ": " + req.rawHeaders[i + 1]);
    relay.write(lines.join("\r\n") + "\r\n\r\n");
    relay.write(head);
    socket.pipe(relay).pipe(socket);
  });
  viewers.add(socket);
  socket.on("close", () => { viewers.delete(socket); relay.destroy(); });
  socket.on("error", () => relay.destroy());
  relay.on("error", () => socket.destroy());
});
server.listen(Number(port), "127.0.0.1", () => console.log("Page", origin));

// Someone can end the Run from the page. Each new one gets the shared plan and a Drover that has not gone quiet yet.
let { run: current } = core.inspectRun();
setInterval(() => {
  const { run: now } = core.inspectRun();
  if (now === current) return;
  current = now;
  started = Date.now();
  plan();
  drover.kill();
  drover = run("Drover", join(here, "field.js"), field, data, "Drover");
}, 1000);

// A one-second trail grows without end. Start a fresh Run every three hours, once nobody is watching.
setInterval(() => {
  if (!viewers.size && Date.now() - started > 3 * 3600_000) void core.endRun(current);
}, 60_000);

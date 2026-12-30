// Stands in front of the page, so one computer can lose Core for a moment while everyone else stays connected.
// Open /drop to try it. The Planning desk does a few things meanwhile, through the real Core, so there is something to miss.
// With /drop?fail, Mule also gets an altitude to drive to, which a ground rover cannot do.
import { randomUUID } from "node:crypto";
import { createServer, request } from "node:http";
import { connect as dial } from "node:net";
import { connect } from "@atlas-field-systems/client";

const [, , core, page, port] = process.argv;
const seconds = 20;
const gone = new Set(); // Addresses without Core for now.
const viewers = new Map(); // The address behind each live connection.
const addressOf = req => req.headers["x-forwarded-for"] ?? "this computer";
const wait = s => new Promise(resolve => setTimeout(resolve, s * 1000));

let busy = false;
async function work(fail) {
  if (busy) return;
  busy = true;
  await wait(3);
  const desk = await connect(core, { kind: "interface", name: "Planning desk", deviceId: "planning-desk-drop" });
  const ask = request => desk.request({ ...request, requestId: randomUUID() });
  const { assets, features = [] } = desk.picture();
  const mule = assets.find(a => a.name === "Mule");
  const here = mule.reports.find(r => r.report === "position").position, turn = Math.random() * 2 * Math.PI;
  const place = { latitude: here.latitude + Math.cos(turn) * 0.0004, longitude: here.longitude + Math.sin(turn) * 0.0004 };
  const feature = { label: "Fuel drop", colour: "orange", note: "Moved while you were away.", geometry: { type: "Point", coordinates: [place.longitude, place.latitude] } };
  const old = features.find(f => f.label === feature.label);
  await ask(old ? { type: "replaceFeature", featureId: old.id, feature } : { type: "createFeature", feature });
  await wait(3);
  await ask({ type: "command", assetId: mule.id, action: { command: "move-to", position: { ...place, ...(fail && { altitude: 1500 }) } } });
  await wait(9);
  desk.close();
  busy = false;
}
function drop(address, fail) {
  gone.add(address);
  setTimeout(() => gone.delete(address), seconds * 1000);
  for (const [socket, from] of viewers) if (from === address) socket.destroy();
  work(fail).catch(error => { busy = false; console.error("Planning desk", error); });
}

const { hostname, port: behind } = new URL(page);
const server = createServer((req, res) => {
  if (/^\/drop(\?fail)?$/.test(req.url)) {
    drop(addressOf(req), req.url.endsWith("fail"));
    return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Core dropped</title>
<body style="background:#0d1011;color:#edf1f1;font:16px system-ui;padding:40px"><p>This computer has no Core for ${seconds} seconds. Go back to your Atlas tab.</p>`);
  }
  const relay = request(page + req.url, { method: req.method, headers: req.headers }, reply => {
    res.writeHead(reply.statusCode, reply.headers);
    reply.pipe(res);
  });
  relay.on("error", () => res.destroy());
  req.pipe(relay);
});
server.on("upgrade", (req, socket, head) => {
  const address = addressOf(req);
  if (gone.has(address)) return socket.destroy();
  const relay = dial(Number(behind), hostname, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(req.rawHeaders[i] + ": " + req.rawHeaders[i + 1]);
    relay.write(lines.join("\r\n") + "\r\n\r\n");
    relay.write(head);
    socket.pipe(relay).pipe(socket);
  });
  viewers.set(socket, address);
  socket.on("close", () => { viewers.delete(socket); relay.destroy(); });
  socket.on("error", () => relay.destroy());
  relay.on("close", () => socket.destroy()).on("error", () => socket.destroy());
});
server.listen(Number(port), "127.0.0.1");

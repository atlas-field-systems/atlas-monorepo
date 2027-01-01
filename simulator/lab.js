import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { setDefaultCACertificates } from "node:tls";
import { setTimeout as poll } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import sharp from "sharp";
import { chromium } from "playwright-core";
import { connect, login, resume } from "@atlas-field-systems/client";
import { empty } from "@atlas-field-systems/simulation/asset";
import { bridge, launch, screen } from "@atlas-field-systems/simulation/field";
import { controls, device } from "./devices.js";
import { current, evidence } from "./evidence.js";
import { monitor } from "./monitor.js";

const patience = 60000;

export function same(label, actual, expected) {
  assert.deepStrictEqual(actual, expected, label);
}

export async function expect(label, read, expected) {
  const deadline = performance.now() + patience;
  const proof = current.getStore();
  for (;;) {
    if (proof?.errors.length) throw proof.errors[0];
    const actual = await read();
    if (isDeepStrictEqual(actual, expected)) {
      proof?.record("check", { label, actual });
      return;
    }
    if (performance.now() >= deadline) same(label, actual, expected);
    await poll(30);
  }
}

async function maps() {
  const tile = await sharp({ create: { width: 512, height: 512, channels: 3,
    background: { r: 128, g: 100, b: 0 } } }).webp({ lossless: true }).toBuffer();
  return async url => {
    if (url.endsWith("/planet")) return Response.json({ tiles: [url + "/{z}/{x}/{y}.pbf"] });
    if (url.endsWith(".json")) return Response.json({ items: [] });
    return new Response(url.endsWith(".webp") ? tile : new Uint8Array());
  };
}

export async function lab(t, { initialAdmin } = {}) {
  const proof = current.getStore() ?? evidence({ kind: "fixed", name: t.name });
  if (!current.getStore()) t.after(() => proof.close());
  const { record, errors, pages } = proof;
  const front = await bridge(await maps());
  let browser, desk, field, id = 0;
  const screens = [], viewers = [], clients = [], log = [], locals = new Map();
  const observer = monitor(proof);
  const url = front.origin;
  function diagnostics() {
    const file = join(field.data, "diagnostics.log");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
  }
  proof.close = async () => {
    if (field) proof.save("core.json", diagnostics());
    desk?.close();
    await browser?.close();
    for (const cable of screens) cable.close();
    try { await field?.close(Math.min(5000, proof.deadline - performance.now())); } finally { front.close(); }
  };
  if (proof.plan.kind === "fixed") screens.push(await screen(url), await screen(url));
  const options = { screens: screens.map(s => s.url), initialAdmin,
    wire: resolve(import.meta.dirname, "../gateway/test/wire.js"),
    gatewayProbe: resolve(import.meta.dirname, "gateway.js"),
  };
  record("setup", { ...options, mode: initialAdmin ? "normal" : "open", terrain: 100, setup: empty });
  function update(event) {
    record("field", event);
    if (!event.state) return;
    const { state, packet, work } = event;
    const local = locals.get(state.key);
    if (state.assignment && !isDeepStrictEqual(state.assignment, local.state?.assignment))
      local.record.push({ assignment: state.assignment });
    local.state = state;
    if (packet) local.record.push(packet);
    if (work) local.record.push({ work });
    observer.asset(event);
  }
  field = await launch(front.home, url, empty, update, error => errors.push(error), options, ({ source, at, entry }) => {
    record(source, { at, entry });
    if (source === "stderr") errors.push(Error(entry));
    if (source === "north") {
      if (entry.event === "picture") return observer.picture("North", entry.run, entry.records);
      log.push(entry);
      observer.gateway(entry);
    } else if (locals.has(source)) locals.get(source).wire.push(entry);
  });
  front.use(field.data);
  setDefaultCACertificates([readFileSync(front.ca, "utf8")]);
  desk = initialAdmin
    ? await resume(url, "Recorder", await login(url, initialAdmin.username, initialAdmin.password))
    : await connect(url, { kind: "interface", name: "Recorder", deviceId: "recorder" });
  function observe(name, client) {
    if (client !== desk) clients.push(name);
    const request = client.request;
    client.request = async input => {
      const run = client.run;
      record(name + " request", input);
      const allowed = client.session.kind !== "plugin" || client.mayCommandAssets(client.session.id);
      const reply = await request(input);
      record(name + " reply", reply);
      if (!allowed && input.type === "command") same("Plugin permission", reply.type, "refused");
      observer.accept(run, input, reply);
      return reply;
    };
    client.watchStatus(status => record(name, { status }));
    client.watchPicture(() => observer.picture(name, client.run, client.picture()));
  }
  observe("client", desk);
  const checkpoint = () => observer.checkpoint(desk, diagnostics, () => [
    ...clients, ...viewers.filter(v => v.screen.connected && !v.page.isClosed()).map(v => v.source),
  ]);
  proof.check = checkpoint;
  async function act(action) {
    if (errors.length) throw errors[0];
    const control = { id: ++id, action, run: desk.run };
    record("control", control);
    await field.act(control);
    record("applied", { id: control.id });
    observer.control(action, control.run);
  }

  let started = false;
  async function startGateway() {
    const from = log.length;
    await act(started ? { kind: "startGateway", key: "north" } :
      { kind: "addGateway", gateway: { key: "north", name: "North" } });
    started = true;
    await expect("Gateway started", () => log.slice(from).some(e => e.event === "listening"), true);
  }

  async function asset(name) {
    const rover = device(name);
    const local = { key: rover.key, record: [], wire: [] };
    locals.set(rover.key, local);
    await act({ kind: "addRover", rover });
    const assigned = () => expect(name + " assignment", () => !!local.state?.assignment, true);
    await assigned();
    return {
      name, key: rover.key, home: rover.route[0], record: local.record,
      get id() { return local.state.assignment.assetId; },
      get work() { return local.state.received; },
      get state() { return local.state; },
      async restart() {
        local.wire = [];
        local.state = undefined;
        await act({ kind: "restart", key: rover.key });
        await assigned();
      },
      async receipt() {
        const { reportId } = local.record.findLast(e => e.reportId);
        await expect(name + " IP receipt for " + reportId, () => {
          const sequence = log.find(e => e.frame?.reportId === reportId)?.frame.sequence;
          return !!sequence && local.wire.some(e => e.frame?.received === sequence);
        }, true);
      },
      do: controls(local, act),
    };
  }

  async function open(index = 0) {
    const cable = screens[index];
    if (!browser) {
      browser = await chromium.launch({ channel: "chrome", executablePath: process.env.CHROME_PATH,
        chromiumSandbox: true, args: ["--enable-unsafe-swiftshader"] });
      record("Chrome", { version: browser.version() });
    }
    const context = await browser.newContext({ permissions: ["local-network-access"], ignoreHTTPSErrors: true,
      reducedMotion: "reduce", deviceScaleFactor: 0.75, viewport: { width: 1280, height: 860 } });
    context.setDefaultTimeout(patience);
    context.on("weberror", error => errors.push(error.error()));
    async function tab() {
      const page = await context.newPage();
      const frames = [], source = "Chrome " + pages.length;
      pages.push(page);
      viewers.push({ page, frames, screen: cable, source });
      await page.exposeFunction("atlasObservation", event => record(source, event));
      await page.addInitScript(() => {
        document.addEventListener("click", e => {
          const button = e.target.closest("button, a, [role=menuitem]");
          if (button) window.atlasObservation({ click: button.ariaLabel || button.textContent });
        }, true);
      });
      page.on("websocket", socket => {
        let run;
        const requests = new Map();
        socket.on("framesent", ({ payload }) => {
          const message = JSON.parse(payload);
          if (message.type === "command") requests.set(message.requestId, message);
          if (message.requestId) record(source + " request", message);
        });
        socket.on("framereceived", ({ payload }) => {
          const frame = JSON.parse(payload);
          if (frame.type === "heartbeat") return;
          frames.push(frame);
          run = frame.run ?? run;
          record(source, frame);
          if (frame.requestId) {
            observer.accept(run, requests.get(frame.requestId), frame);
            requests.delete(frame.requestId);
          }
          if (frame.records) observer.picture(source, run, frame.records);
        });
      });
      await page.goto(cable.url);
      if (!initialAdmin) await page.getByText("Open Run, no sign-in").waitFor();
      return { page, frames };
    }
    const operate = action => () => { record("screen " + index, action); cable[action](); };
    return { ...await tab(), tab: async () => (await tab()).page,
      down: operate("down"), up: operate("up"), hold: operate("hold"), release: operate("release") };
  }
  return {
    url, desk, log, asset, observe, open, startGateway, act, checkpoint, diagnostics,
    instance: join(field.data, "gateway-north"),
    stopGateway: () => act({ kind: "stopGateway", key: "north" }),
    disconnect: () => act({ kind: "detach", key: "north" }),
    reconnect: () => act({ kind: "attach", key: "north" }),
    async restartCore(during) {
      const watching = viewers.filter(v => !v.page.isClosed() && v.screen.connected).map(v => [v.frames, v.frames.length]);
      await act({ kind: "stopCore" });
      await expect("recorder noticed Core stopped", () => desk.status(), "stale");
      await during?.();
      await act({ kind: "startCore" });
      for (const [frames, from] of watching)
        await expect("Chrome rejoined the same Run", () => frames.slice(from).find(f => f.type === "snapshot")?.run, desk.run);
      await expect("recorder reconnected", () => desk.status(), "live");
    },
    archive(run) {
      return readFileSync(join(field.data, "archives", run, run + ".jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    },
  };
}

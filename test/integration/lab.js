import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, connect as dial } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as poll } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import sharp from "sharp";
import { chromium } from "playwright-core";
import { connect, login, resume } from "@atlas-field-systems/client";
import { fixture } from "../../core/test/fixture.js";

// A computer without a graphics card needs many seconds to draw the map.
const patience = 60000;

export function same(label, actual, expected) {
  try { assert.deepStrictEqual(actual, expected); }
  catch (error) { throw new Error(label + "\n" + error.message); }
}

export async function expect(label, read, expected) {
  const deadline = performance.now() + patience;
  for (;;) {
    const actual = await read();
    if (isDeepStrictEqual(actual, expected)) return;
    if (performance.now() >= deadline) same(label, actual, expected);
    await poll(30);
  }
}

// A separate switch for each Core connection. TLS and WebSocket pass through unchanged.
async function cable() {
  const sockets = new Set();
  let target;
  const listener = createServer(socket => {
    if (!target) return socket.destroy();
    const peer = dial(target, "127.0.0.1");
    const drop = () => { sockets.delete(socket); socket.destroy(); peer.destroy(); };
    sockets.add(socket);
    for (const end of [socket, peer]) end.on("error", drop).on("close", drop);
    socket.pipe(peer).pipe(socket);
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  return {
    url: "https://127.0.0.1:" + listener.address().port,
    get connected() { return !!target; },
    up(port) { target = port; },
    down() { target = undefined; for (const socket of sockets) socket.destroy(); },
    hold() { for (const socket of sockets) socket.pause(); },
    release() { for (const socket of sockets) socket.resume(); },
    close() { this.down(); listener.close(); },
  };
}

const cli = "gateway/dist/cli/index.js";
const here = import.meta.dirname;

export async function lab(t, { initialAdmin } = {}) {
  const children = new Set(), errors = [];
  let browser, desk, gateway, core;
  const cables = await Promise.all([cable(), cable(), cable()]);
  const [uplink, ...screens] = cables;
  t.after(async () => {
    desk?.close();
    await browser?.close();
    for (const cable of cables) cable.close();
    await Promise.all([...children].map(p => p.stop()));
    await core?.close();
  });
  const f = fixture(t);
  t.after(() => same("Chrome and child errors", errors, []));
  // Empty vector tiles, flat Terrarium terrain at 100 m. No public map requests.
  const tile = await sharp({ create: { width: 512, height: 512, channels: 3,
    background: { r: 128, g: 100, b: 0 } } }).webp({ lossless: true }).toBuffer();
  async function mapFetch(url) {
    if (url.endsWith("/planet")) return Response.json({ tiles: [url + "/{z}/{x}/{y}.pbf"] });
    if (url.endsWith(".json")) return Response.json({ items: [] });
    return new Response(url.endsWith(".webp") ? tile : new Uint8Array());
  }
  const options = { now: () => new Date(), interfaces: screens.map(s => s.url), mapFetch,
    mode: initialAdmin ? "normal" : "open", initialAdmin };
  core = await f.start(false, options);
  const { url } = core;
  const port = Number(new URL(url).port);
  for (const cable of cables) cable.up(port);
  desk = initialAdmin
    ? await resume(url, "Recorder", await login(url, initialAdmin.username, initialAdmin.password))
    : await connect(url, { kind: "interface", name: "Recorder", deviceId: "recorder" });
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome-stable",
    chromiumSandbox: true, args: ["--enable-unsafe-swiftshader"],
  });

  const env = { ...process.env, ATLAS_HOME: f.data, TMPDIR: f.data, ATLAS_IP_INTERFACE: "127.0.0.1",
    TEST_GROUP: "239.253." + randomInt(256) + "." + randomInt(1, 255), TEST_PORT: "0" };
  const trust = join(f.data, "trust"), instance = join(f.data, "instance");
  mkdirSync(instance);
  function launch(file, args, log) {
    const child = fork(file, args, { silent: true, env, execArgv: ["--import", join(here, "network.js"),
      "--import", "./gateway/test/wire.js"] });
    createInterface({ input: child.stdout }).on("line", line => log.push(JSON.parse(line)));
    child.stderr.on("data", bytes => errors.push(String(bytes)));
    const closed = once(child, "close");
    const handle = {
      child, closed,
      async stop() { child.kill(); await closed; children.delete(handle); },
    };
    children.add(handle);
    return handle;
  }

  const log = [];
  async function startGateway() {
    const from = log.length;
    gateway = launch(cli, ["start", "--fieldlink", "ip", "--core", uplink.url, "--ca", join(f.data, "cert"),
      "--instance", instance, "--name", "North", "--trust", trust], log);
    await expect("Gateway started", () => errors[0] ?? log.slice(from).some(e => e.event === "listening"), true);
    env.TEST_PORT = String(log.find(e => e.event === "discovery").port);
  }

  async function asset(name) {
    const file = join(f.data, name);
    execFileSync(process.execPath, [cli, "rover-file", "--trust", trust, "--id", name.toLowerCase(), "--out", file], { env });
    const record = [];
    let processHandle, wire;
    async function boot() {
      const from = record.length;
      wire = [];
      processHandle = launch(join(here, "asset.js"), [file, name], wire);
      processHandle.child.on("message", message => { if (message.entry) record.push(message.entry); });
      await expect(name + " assignment", () => errors[0] ?? record.slice(from).some(e => e.assignment), true);
    }
    await boot();
    return {
      name, record,
      get id() { return record.findLast(e => e.assignment).assignment.assetId; },
      get work() { return record.findLast(e => e.assignment || e.work)?.work; },
      async restart() { await processHandle.stop(); await boot(); },
      async receipt() {
        const { reportId } = record.findLast(e => e.reportId);
        await expect(name + " IP receipt for " + reportId, () => {
          const sequence = log.find(e => e.frame?.reportId === reportId)?.frame.sequence;
          return !!sequence && wire.some(e => e.frame?.received === sequence);
        }, true);
      },
      async do(action, value) {
        const child = processHandle.child;
        const reply = new Promise(resolve => {
          function received(message) { if (!message.entry) { child.off("message", received); resolve(message); } }
          child.on("message", received);
        });
        child.send({ action, value });
        const message = await Promise.race([reply, processHandle.closed.then(() => "Asset exited")]);
        assert.equal(message, "ok", name + " " + action + ": " + message);
      },
    };
  }

  const viewers = [];
  async function open(index = 0) {
    const screen = screens[index];
    const context = await browser.newContext({ permissions: ["local-network-access"], ignoreHTTPSErrors: true, reducedMotion: "reduce", deviceScaleFactor: 0.75, viewport: { width: 1280, height: 860 } });
    context.setDefaultTimeout(patience);
    context.on("weberror", error => errors.push(error.error().message));
    // clickButton() reads this to tell whether its click landed on a button that was turned off.
    await context.addInitScript(() => addEventListener("pointerdown", e => window.pressedOff = !!e.target.closest?.("button:disabled"), true));
    // Serve only Vite's output. All API traffic goes to the real Core.
    await context.route(screen.url + "/**", route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/" || pathname.startsWith("/assets/"))
        return route.fulfill({ path: join("interface/dist", pathname === "/" ? "index.html" : pathname) });
      return route.continue();
    });
    async function tab() {
      const page = await context.newPage();
      await page.goto(screen.url);
      if (!initialAdmin) await page.getByText("Open Run, no sign-in").waitFor();
      return page;
    }
    const page = await context.newPage();
    const frames = [];
    viewers.push({ frames, screen });
    page.on("websocket", socket => socket.on("framereceived", ({ payload }) => {
      const frame = JSON.parse(payload);
      if (frame.type !== "heartbeat") frames.push(frame);
    }));
    await page.goto(screen.url);
    if (!initialAdmin) await page.getByText("Open Run, no sign-in").waitFor();
    return { page, frames, /** Another tab of the same browser. */ tab, down: () => screen.down(), up: () => screen.up(port),
      hold: () => screen.hold(), release: () => screen.release() };
  }
  return {
    url, desk, log, asset, open, startGateway, instance,
    stopGateway: () => gateway.stop(),
    disconnect: () => uplink.down(), reconnect: () => uplink.up(port),
    async restartCore(during) {
      const watching = viewers.filter(v => v.screen.connected).map(v => [v.frames, v.frames.length]);
      await core.close();
      core = undefined;
      await expect("recorder noticed Core stopped", () => desk.status(), "stale");
      await during?.();
      core = await f.start(false, { ...options, port });
      for (const [frames, from] of watching)
        await expect("Chrome rejoined the same Run", () => frames.slice(from).find(f => f.type === "snapshot")?.run, desk.run);
      await expect("recorder reconnected", () => desk.status(), "live");
    },
    diagnostics() {
      return readFileSync(join(f.data, "diagnostics.log"), "utf8").trim().split("\n").map(JSON.parse);
    },
    archive(run) {
      return readFileSync(join(f.data, "archives", run, run + ".jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    },
  };
}

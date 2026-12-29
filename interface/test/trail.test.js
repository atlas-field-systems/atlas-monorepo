// The page's own trail against Core's, in a real browser, through lost connections and late Positions.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { setDefaultCACertificates } from "node:tls";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { connect } from "@atlas-field-systems/client";
import { startCore } from "@atlas-field-systems/core";

test("An open trail matches Core's after reconnects and late Positions", async t => {
  const data = mkdtempSync(join(tmpdir(), "atlas-interface-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", "key", "-out", "cert"], { cwd: data, stdio: "ignore" });
  const cert = readFileSync(join(data, "cert"), "utf8"), key = readFileSync(join(data, "key"));
  setDefaultCACertificates([cert]);
  const start = port => startCore({ data, cert, key, port });
  let core = await start();
  const { url } = core;
  const north = await connect(url, { kind: "gateway", name: "North" });
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome-stable", chromiumSandbox: true });
  t.after(async () => {
    await browser.close();
    north.close();
    await core.close();
    rmSync(data, { recursive: true });
  });

  const began = Date.now() - 60_000;
  let sent = 0;
  const contact = async live => { while ((north.status() === "live") !== live) await wait(20); };
  async function send(...seconds) {
    await contact(true);
    for (const second of seconds) {
      const measurement = { report: "position", measuredAt: new Date(began + second * 1000).toISOString(), position: { latitude: -35, longitude: 145 + second / 1000, altitude: 0 } };
      const reply = await north.request({ type: "report", requestId: "p" + ++sent, reportId: "fix", assetId: "A1", measurement });
      assert.equal(reply.type, "accepted");
    }
  }
  const description = { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} };
  await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
  await send(1, 2, 3, 5);

  const { outputFiles: [bundle] } = await build({
    stdin: { contents: 'import * as page from "./core"; window.atlas = page;', resolveDir: join(import.meta.dirname, "../src") },
    bundle: true, write: false, format: "esm", target: "esnext",
  });
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${url}/runs/${north.run}/assets/A1/trail`);
  await page.evaluate(() => { document.body.innerHTML = '<div class="boot"></div>'; });
  // Positions that reach the page after Core has read its trail and before the page has it.
  let meanwhile = [];
  await page.route("**/trail", async route => {
    const response = await route.fetch();
    await send(...meanwhile);
    await wait(100);
    await route.fulfill({ response });
  });
  const loaded = () => page.waitForResponse("**/trail").then(() => wait(300));
  const seen = () => page.evaluate(began => atlas.useTrails.getState().A1.map(({ time }) => (time - began) / 1000), began);

  await page.addScriptTag({ type: "module", content: bundle.text });
  await page.waitForFunction(() => window.atlas);
  meanwhile = [7, 8, 6];
  await Promise.all([loaded(), page.evaluate(() => atlas.openTrail("A1"))]);
  assert.deepEqual(await seen(), [1, 2, 3, 5, 6, 7, 8]);
  await send(4);
  await wait(200);
  assert.deepEqual(await seen(), [1, 2, 3, 4, 5, 6, 7, 8]);

  for (const next of [10, 20, 30]) {
    const { port } = new URL(url);
    meanwhile = [next + 5, next + 6, next + 4];
    const again = loaded();
    await core.close();
    await contact(false);
    core = await start(Number(port));
    await send(next + 3, next, next + 1); // The current fix arrives first, then the missed ones.
    await again;
    await send(next + 2);
  }
  await wait(200);
  meanwhile = [];
  const { points } = await page.evaluate(() => atlas.desk.trail("A1"));
  assert.deepEqual(await seen(), points.map(({ measurement }) => (Date.parse(measurement.measuredAt) - began) / 1000));
  assert.equal(points.length, sent);
  assert.deepEqual(errors, []);
});

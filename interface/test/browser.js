import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localTls } from "../../test/tls.js";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { connect } from "@atlas-field-systems/client";
import { startCore } from "@atlas-field-systems/core";

export function registerScout(north) {
  const description = { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} };
  return north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
}

export async function workspace(t, heightAt) {
  const data = mkdtempSync(join(tmpdir(), "atlas-interface-"));
  const tls = localTls(data);
  const start = port => startCore({ data, ...tls, port, heightAt });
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

  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  async function openPage(contents) {
    const { outputFiles: [bundle] } = await build({
      stdin: { contents, loader: "tsx", resolveDir: join(import.meta.dirname, "../src") },
      loader: { ".woff2": "dataurl", ".css": "empty" },
      bundle: true, jsx: "automatic", write: false, format: "esm", target: "esnext",
    });
    await page.goto(`${url}/runs/${north.run}/assets/A1/trail`);
    await page.evaluate(() => { document.body.innerHTML = '<div class="boot"></div>'; });
    await page.addScriptTag({ type: "module", content: bundle.text });
    await page.waitForFunction(() => window.atlas);
  }
  async function restart(disconnected) {
    await core.close();
    await disconnected();
    core = await start(Number(new URL(url).port));
  }
  return { north, page, openPage, restart };
}

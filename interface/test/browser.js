import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setDefaultCACertificates } from "node:tls";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { connect } from "@atlas-field-systems/client";
import { startCore } from "@atlas-field-systems/core";

export async function workspace(t, heightAt) {
  const data = mkdtempSync(join(tmpdir(), "atlas-interface-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", "key", "-out", "cert"], { cwd: data, stdio: "ignore" });
  const cert = readFileSync(join(data, "cert"), "utf8"), key = readFileSync(join(data, "key"));
  setDefaultCACertificates([cert]);
  const start = port => startCore({ data, cert, key, port, heightAt });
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

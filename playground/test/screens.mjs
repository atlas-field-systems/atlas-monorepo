import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { button, place, visible } from "../../test/integration/parity.js";
import { serve } from "../control.ts";
import { attach } from "../client.ts";
import { twoRovers } from "../model.ts";

export const stationary = {
  ...twoRovers,
  rovers: twoRovers.rovers.map((r) => (r.key === "scout" ? { ...r, route: [r.route[0]] } : r)),
};

export async function screens(t, setup = twoRovers) {
  const tile = await sharp({
    create: { width: 512, height: 512, channels: 3, background: { r: 128, g: 100, b: 0 } },
  })
    .webp({ lossless: true })
    .toBuffer();
  const app = await serve({
    setup,
    mapFetch: async (url) => {
      if (url.endsWith("/planet")) return Response.json({ tiles: [url + "/{z}/{x}/{y}.pbf"] });
      if (url.endsWith(".json")) return Response.json({ items: [] });
      return new Response(url.endsWith(".webp") ? tile : new Uint8Array());
    },
  });
  t.after(() => app.close());
  const browser = await chromium.launch({
    channel: "chrome",
    chromiumSandbox: true,
    args: ["--enable-unsafe-swiftshader"],
  });
  t.after(() => browser.close());
  const errors = [];
  t.after(() => assert.deepEqual(errors, []));
  async function profile() {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      permissions: ["local-network-access"],
      reducedMotion: "reduce",
      deviceScaleFactor: 0.75,
      viewport: { width: 1366, height: 900 },
    });
    context.on("weberror", (error) => errors.push(error.error().message));
    context.setDefaultTimeout(60000);
    return context.newPage();
  }
  const desk = await profile();
  const capture = async (page, name) => {
    if (process.env.ATLAS_EVIDENCE)
      await page.screenshot({ path: join(process.env.ATLAS_EVIDENCE, name + ".png") });
  };
  const api = attach(app.url, "Inspector");
  const current = async () => {
    for await (const frame of api.watch()) return frame;
  };
  const wait = (check) => t.waitFor(check, { timeout: 13000 });
  await desk.goto(app.url);
  await desk.getByText("In contact", { exact: true }).first().waitFor();
  const popup = desk.waitForEvent("popup");
  await desk.getByRole("link", { name: /Atlas Interface/ }).click();
  const atlas = await popup;
  await atlas.getByText("Open Run, no sign-in").waitFor();
  const click = (name) => button(desk, name).click();
  const choose = (name) =>
    desk
      .locator("#tree .node")
      .filter({ has: desk.getByText(name, { exact: true }) })
      .click();
  async function operator() {
    const page = await profile();
    await page.goto((await current()).interfaceUrl);
    return page;
  }
  return { desk, atlas, click, choose, operator, capture, current, wait };
}

export async function manualResponses(desk) {
  const responses = desk.getByLabel("Task responses", { exact: true });
  await responses.selectOption("manual");
  await button(desk, "Confirm queue").waitFor();
  return responses;
}

export async function move(desk, position) {
  await button(desk, "Move").click();
  const form = desk.locator("#move");
  await form.getByLabel("Latitude").fill(String(position.latitude));
  await form.getByLabel("Longitude").fill(String(position.longitude));
  await button(form, "Move here").click();
  await visible(desk.locator("#rover"), place(position));
}

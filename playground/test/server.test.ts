import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { get } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attach } from "../client.ts";
import { serve } from "../control.ts";
import { empty } from "../model.ts";
import { bridge } from "@atlas-field-systems/simulation/field";

test("refreshing Atlas after a rebuild loads the new entry script", async t => {
  const dist = mkdtempSync(join(tmpdir(), "atlas-build-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  mkdirSync(join(dist, "assets"));
  const build = (version: string) => {
    writeFileSync(join(dist, "index.html"), `<script src="/assets/${version}.js"></script>`);
    writeFileSync(join(dist, "assets", version + ".js"), version);
  };
  build("first");
  const host = await bridge(fetch, dist);
  t.after(() => host.close());
  const read = (path: string) => new Promise<string>((resolve, reject) => {
    get(host.origin + path, { ca: readFileSync(host.ca) }, res => {
      let body = "";
      res.setEncoding("utf8").on("data", chunk => { body += chunk; });
      res.on("end", () => resolve(body));
    }).on("error", reject);
  });
  assert.match(await read("/"), /first.js/);
  rmSync(join(dist, "assets", "first.js"));
  build("second");
  const entry = /src="([^"]+)"/.exec(await read("/"))!;
  assert.equal(await read(entry[1]!), "second");
});

test("a slow viewer skips superseded frames and catches up on drain", async t => {
  const app = await serve({ setup: empty });
  t.after(() => app.close());
  const api = attach(app.url, "Viewer");
  const stream = api.watch()[Symbol.asyncIterator]();
  const requests = channel("http.server.request.start");
  let output!: ServerResponse;
  function capture(message: unknown) {
    output = (message as { response: ServerResponse }).response;
  }
  requests.subscribe(capture);
  const first = await stream.next().finally(() => requests.unsubscribe(capture));
  assert.ok(!first.done);
  // Hold just this response so the test does not depend on TCP buffer sizes.
  output.cork();
  const act = () => api.act(first.value.run, { kind: "patrol", connected: false });
  for (let i = 0; i < 100 && !output.writableNeedDrain; i++) await act();
  assert.ok(output.writableNeedDrain);
  const queued = output.writableLength;
  for (let i = 0; i < 10; i++) await act();
  const last = await act();
  assert.equal(output.writableLength, queued);
  output.uncork();
  for (;;) {
    const next = await stream.next();
    assert.ok(!next.done);
    const item = next.value.recent.at(-1)?.item;
    if (item?.source === "control" && item.receipt.id === last.id) break;
  }
  await stream.return?.();
});

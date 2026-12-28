import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkFieldlink } from "@atlas-field-systems/gateway/sdk/check";
import { randomBytes } from "node:crypto";

process.env.ATLAS_IP_INTERFACE = "127.0.0.1";
const ip = await import("@atlas-field-systems/gateway/ip");
const { join: connect } = await import("@atlas-field-systems/gateway/ip/asset");

function check(t, change = link => link) {
  const dir = mkdtempSync(join(tmpdir(), "atlas-link-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const trust = join(dir, "trust");
  const file = join(dir, "file");
  const record = JSON.stringify({ localId: "scout", key: randomBytes(32).toString("hex") });
  for (const path of [trust, file]) writeFileSync(path, record, { mode: 0o600 });
  return checkFieldlink({ ...ip, default: options => change(ip.default(options)) },
    { trust }, (asset, signal) => connect(file, asset, undefined, { signal, retryMs: 0 }),
    { chunkSize: { valid: 8, invalid: 0 } });
}

test("Both IP ends pass the shared Fieldlink check", t => check(t));

test("The shared check identifies a partial queue", async t => {
  await assert.rejects(check(t, link => ({
    ...link,
    send(id, work) { link.send(id, { ...work, tasks: work.tasks.slice(0, 1) }); },
  })), /complete queue/);
});

test("The shared check identifies a lost report", async t => {
  await assert.rejects(check(t, link => ({
    ...link,
    start(gateway) {
      return link.start({ ...gateway, async report(id, report) {
        if (report.measurement?.report !== "battery") await gateway.report(id, report);
      } });
    },
  })), /Lost report.*battery/);
});

test("The shared check identifies a premature end to catch-up", async t => {
  await assert.rejects(check(t, link => ({
    ...link,
    start(gateway) {
      return link.start({ ...gateway, async backlog(id, pending) {
        await gateway.backlog(id, pending);
        if (pending) await gateway.backlog(id, false);
      } });
    },
  })), /catch-up too early/);
});

test("The shared check requires remote edits to take effect", async t => {
  await assert.rejects(check(t, link => ({ ...link, edit() {} })), /Ignored edit to chunkSize/);
});

test("The shared check rejects confirmation before the report is saved", async t => {
  await assert.rejects(check(t, link => ({
    ...link,
    start(gateway) {
      return link.start({ ...gateway, async report(id, report) { void gateway.report(id, report); } });
    },
  })), /confirmed before/);
});

test("The shared check catches a Task update replayed after its equal-time cancellation", async t => {
  let held;
  await assert.rejects(check(t, link => ({
    ...link,
    start(gateway) {
      return link.start({ ...gateway, async report(id, report) {
        if (report.update?.reason === "Halfway") {
          held = report;
          return;
        }
        await gateway.report(id, report);
        if (report.update?.state === "cancelled") await gateway.report(id, held);
      } });
    },
  })), /Reversed equal-time reports progress and cancel/);
});

import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type connect, TransportError, ValidationError } from "@atlas-field-systems/client";
import type { Report } from "@atlas-field-systems/gateway/sdk";
import { save } from "./instance.js";
import { replay } from "../sdk/replay.js";

type Client = Awaited<ReturnType<typeof connect>>;
type Saved = Report & { receivedAt: string; file: string };

export function temporaryStorage() {
  const dir = mkdtempSync(join(tmpdir(), "atlas-gateway-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit());
  return dir;
}

export function storage(client: Client, dir: string) {
  const recovered = new Map<string, Set<Saved>>();
  // Filenames keep receipt order when event times tie. Only a rename commits a report.
  let sequence = 0;
  for (const name of readdirSync(dir).sort()) {
    if (name === "instance.json.tmp" || /^report-\d+\.json\.tmp$/.test(name)) {
      unlinkSync(join(dir, name));
      continue;
    }
    const match = /^report-(\d+)\.json$/.exec(name);
    if (!match) continue;
    sequence = Number(match[1]);
    const file = join(dir, name);
    const { run, gatewayId, assetId, receivedAt, report } = JSON.parse(readFileSync(file, "utf8"));
    if (run !== client.run || gatewayId !== client.session.id) {
      console.log(JSON.stringify({ event: "dropped", at: new Date().toISOString(), reason: "Previous Gateway registration" }));
      unlinkSync(file);
      continue;
    }
    if (report.upload) report.upload.bytes = Buffer.from(report.upload.bytes, "base64");
    if (!recovered.has(assetId)) recovered.set(assetId, new Set());
    recovered.get(assetId)!.add({ ...report, file, receivedAt });
  }
  const nextFile = () => join(dir, "report-" + String(++sequence).padStart(16, "0") + ".json");
  return (assetId: string) => reports(client, assetId, recovered.get(assetId) ?? new Set(), nextFile);
}

function reports(client: Client, assetId: string, waiting: Set<Saved>, nextFile: () => string) {
  const run = client.run;
  let lastThread = 0;
  function countThread(report: Report) {
    if ("measurement" in report && report.measurement.report === "observation")
      lastThread = Math.max(lastThread, report.measurement.thread);
  }
  for (const report of waiting) countThread(report);
  let fieldlinkPending = false;
  let gatewayPending = false;
  let uploads = Promise.resolve();
  let sending = Promise.resolve();

  function schedule(send: () => Promise<void>, upload = false) {
    if (client.status() !== "live") return;
    const next = (upload ? uploads : sending).then(send).catch(error => {
      if (!(error instanceof TransportError)) throw error;
      // HTTPS can break while the live connection stays up.
      if (upload && client.status() === "live") setTimeout(() => schedule(send, true), 1000);
    });
    if (upload) uploads = next;
    else sending = next;
    return next;
  }

  async function backlog(pending: boolean) {
    gatewayPending = pending;
    const flags = { assetId, gatewayPending, fieldlinkPending };
    const reply = await client.request({ type: "backlog", requestId: randomUUID(), ...flags });
    if (reply.type === "refused") throw Error(reply.reason);
    console.log(JSON.stringify({ event: "backlog", at: new Date().toISOString(), ...flags }));
  }

  function send(report: Saved) {
    const requestId = randomUUID();
    if ("upload" in report) {
      const { bytes, ...metadata } = report.upload;
      return client.upload({ ...metadata, assetId, requestId }, bytes);
    }
    const base = { requestId, assetId, reportId: report.reportId };
    return client.request("queue" in report
      ? { ...base, type: "queue", queue: report.queue }
      : "update" in report
        ? { ...base, type: "task", update: report.update }
        : { ...base, type: "report", measurement: report.measurement });
  }

  async function forward(report: Saved) {
    if (run !== client.run || !waiting.has(report)) return;
    const { reportId, receivedAt } = report;
    const forwardedAt = new Date().toISOString();
    const reply = await send(report).catch(error => {
      if (error instanceof ValidationError) return { type: "invalid" as const, reason: error.message };
      throw error;
    });
    if (client.run !== run) return;
    unlinkSync(report.file);
    waiting.delete(report);
    const trace = { at: new Date().toISOString(), receivedAt, forwardedAt, assetId, reportId };
    if (reply.type === "invalid" || reply.type === "refused") {
      const source = reply.type === "invalid" ? "client" : "core";
      console.log(JSON.stringify({ event: "skipped", ...trace, source, reason: reply.reason }));
    } else {
      const event = "upload" in report ? "uploaded" : "measurement" in report ? "forwarded" : "confirmed";
      console.log(JSON.stringify({ event, ...trace }));
    }
    if (gatewayPending && !waiting.size) await backlog(false);
  }

  return {
    get lastThread() { return lastThread; },
    receive(report: Report) {
      const file = nextFile();
      const receivedAt = new Date().toISOString();
      const entry = { run: client.run, gatewayId: client.session.id, assetId, receivedAt, report };
      if ("upload" in report) {
        const bytes = Buffer.from(report.upload.bytes).toString("base64");
        save(file, { ...entry, report: { ...report, upload: { ...report.upload, bytes } } });
      } else save(file, entry);
      const saved = { ...report, file, receivedAt };
      waiting.add(saved);
      countThread(report);
      schedule(() => forward(saved), "upload" in saved);
    },
    async fieldlink(pending: boolean) {
      if (fieldlinkPending === pending) return;
      fieldlinkPending = pending;
      await schedule(() => backlog(waiting.size > 0));
    },
    resume() {
      const batch = replay(waiting);
      schedule(() => backlog(batch.length > 0));
      for (const report of batch) schedule(() => forward(report), "upload" in report);
    },
  };
}

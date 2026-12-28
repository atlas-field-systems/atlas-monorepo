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
    if (!recovered.has(assetId)) recovered.set(assetId, new Set());
    recovered.get(assetId)!.add({ ...report, file, receivedAt });
  }
  const nextFile = () => join(dir, "report-" + String(++sequence).padStart(16, "0") + ".json");
  return (assetId: string) => reports(client, assetId, recovered.get(assetId) ?? new Set(), nextFile);
}

function reports(client: Client, assetId: string, waiting: Set<Saved>, nextFile: () => string) {
  let fieldlinkPending = false;
  let sending = Promise.resolve();

  function schedule(send: () => Promise<void>) {
    if (client.status() !== "live") return;
    sending = sending.then(send).catch(error => {
      if (!(error instanceof TransportError)) throw error;
    });
    return sending;
  }

  async function backlog(gatewayPending: boolean) {
    const flags = { assetId, gatewayPending, fieldlinkPending };
    const reply = await client.request({ type: "backlog", requestId: randomUUID(), ...flags });
    if (reply.type === "refused") throw Error(reply.reason);
    console.log(JSON.stringify({ event: "backlog", at: new Date().toISOString(), ...flags }));
  }

  async function forward(report: Saved) {
    const { reportId, receivedAt } = report;
    const forwardedAt = new Date().toISOString();
    const base = { requestId: randomUUID(), assetId, reportId };
    const reply = await client.request("queue" in report
      ? { ...base, type: "queue", queue: report.queue }
      : "update" in report
        ? { ...base, type: "task", update: report.update }
        : { ...base, type: "report", measurement: report.measurement }).catch(error => {
          if (error instanceof ValidationError) return { type: "invalid" as const, reason: error.message };
          throw error;
        });
    unlinkSync(report.file);
    waiting.delete(report);
    const trace = { at: new Date().toISOString(), receivedAt, forwardedAt, assetId, reportId };
    if (reply.type === "invalid" || reply.type === "refused") {
      const source = reply.type === "invalid" ? "client" : "core";
      console.log(JSON.stringify({ event: "skipped", ...trace, source, reason: reply.reason }));
    } else {
      console.log(JSON.stringify({ event: "measurement" in report ? "forwarded" : "confirmed", ...trace }));
    }
  }

  return {
    receive(report: Report) {
      const file = nextFile();
      const receivedAt = new Date().toISOString();
      const entry = { run: client.run, gatewayId: client.session.id, assetId, receivedAt, report };
      save(file, entry);
      const saved = { ...report, file, receivedAt };
      waiting.add(saved);
      schedule(() => forward(saved));
    },
    async fieldlink(pending: boolean) {
      if (fieldlinkPending === pending) return;
      fieldlinkPending = pending;
      await schedule(() => backlog(waiting.size > 0));
    },
    resume() {
      const batch = replay(waiting);
      return schedule(async () => {
        await backlog(batch.length > 0);
        for (const report of batch) await forward(report);
        if (batch.length) await backlog(false);
      });
    },
  };
}

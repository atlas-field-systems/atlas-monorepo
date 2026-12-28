import { randomUUID } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type connect, TransportError, ValidationError } from "@atlas-field-systems/client";
import type { Report } from "@atlas-field-systems/gateway/sdk";
import { replay } from "../sdk/replay.js";

type Client = Awaited<ReturnType<typeof connect>>;
type Saved = Report & { receivedAt: string; file: string };

export function temporaryStorage() {
  const dir = mkdtempSync(join(tmpdir(), "atlas-gateway-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit());
  return dir;
}

export function reports(client: Client, assetId: string, dir: string) {
  const waiting = new Set<Saved>();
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
    const trace = { receivedAt, forwardedAt, assetId, reportId };
    if (reply.type === "invalid" || reply.type === "refused") {
      const source = reply.type === "invalid" ? "client" : "core";
      console.log(JSON.stringify({ event: "skipped", ...trace, source, reason: reply.reason }));
    } else {
      console.log(JSON.stringify({ event: "measurement" in report ? "forwarded" : "confirmed", ...trace }));
    }
    unlinkSync(report.file);
    waiting.delete(report);
  }

  return {
    receive(report: Report) {
      const file = join(dir, randomUUID() + ".json");
      const receivedAt = new Date().toISOString();
      const entry = { run: client.run, gatewayId: client.session.id, assetId, receivedAt, report };
      writeFileSync(file + ".tmp", JSON.stringify(entry), { flush: true, mode: 0o600 });
      renameSync(file + ".tmp", file);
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

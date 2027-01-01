import * as z from "zod/mini";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type connect, TransportError, ValidationError } from "@atlas-field-systems/client";
import { invalidRequest, isRequest, isUpload, type Api } from "@atlas-field-systems/api";
import type { Report } from "@atlas-field-systems/gateway/sdk";
import { save } from "./instance.js";
import { observedThread, replay } from "../sdk/replay.js";

type Client = Awaited<ReturnType<typeof connect>>;
type FileReport = Extract<Report, { upload: unknown }>;
type Pending = FileReport | Api["QueueRequest"] | Api["TaskRequest"] | Api["ReportRequest"];
type Saved = Pending & { receivedAt: string; file: string };

const fileReport = z.strictObject({
  reportId: z.string().check(z.minLength(1)),
  upload: z.looseObject({ bytes: z.instanceof(Uint8Array) }),
});
const receipt = z.object({
  run: z.string(), gatewayId: z.string(), assetId: z.string(), receivedAt: z.string(), report: z.looseObject({}),
});

function prepare(report: unknown, assetId: string, receivedAt: string): Pending | undefined {
  const header = { assetId, requestId: randomUUID() };
  function skip(reason: string) {
    const reportId = report && typeof report === "object" && "reportId" in report ? report.reportId : undefined;
    console.log(JSON.stringify({ event: "skipped", at: receivedAt, receivedAt, assetId, reportId, source: "client", reason }));
    return undefined;
  }
  if (!report || typeof report !== "object") return skip("Invalid report");
  if ("upload" in report) {
    const parsed = fileReport.safeParse(report);
    if (!parsed.success) return skip("Invalid upload");
    const { reportId, upload: { bytes, ...fields } } = parsed.data;
    const metadata = { ...fields, ...header };
    if (!isUpload(metadata)) return skip("Invalid upload");
    return { reportId, upload: { name: metadata.name, note: metadata.note, bytes } };
  }
  const type = "queue" in report ? "queue" : "update" in report ? "task" : "report";
  const input = { ...report, ...header, type } as const;
  return isRequest(input) ? input : skip(invalidRequest(input));
}

export function validReport(report: unknown, assetId: string, receivedAt: string): report is Report {
  return !!prepare(report, assetId, receivedAt);
}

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
    const { run, gatewayId, assetId, receivedAt, report } = receipt.parse(JSON.parse(readFileSync(file, "utf8")));
    if (run !== client.run || gatewayId !== client.session.id) {
      console.log(JSON.stringify({ event: "dropped", at: new Date().toISOString(), reason: "Previous Gateway registration" }));
      unlinkSync(file);
      continue;
    }
    if (report.upload) {
      const upload = z.looseObject({ bytes: z.string() }).parse(report.upload);
      report.upload = { ...upload, bytes: Buffer.from(upload.bytes, "base64") };
    }
    const pending = prepare(report, assetId, receivedAt);
    if (!pending) throw Error("Invalid saved report");
    const waiting = recovered.get(assetId) ?? new Set<Saved>();
    waiting.add({ ...pending, file, receivedAt });
    recovered.set(assetId, waiting);
  }
  const nextFile = () => join(dir, "report-" + String(++sequence).padStart(16, "0") + ".json");
  return (assetId: string) => reports(client, assetId, recovered.get(assetId) ?? new Set(), nextFile);
}

function reports(client: Client, assetId: string, waiting: Set<Saved>, nextFile: () => string) {
  const run = client.run;
  let lastThread = 0;
  function countThread(report: Report) {
    lastThread = Math.max(lastThread, observedThread(report));
  }
  for (const report of waiting) countThread(report);
  let fieldlinkPending = false;
  let gatewayPending = false;
  const streams = { reports: Promise.resolve(), uploads: Promise.resolve() };
  function schedule(send: () => Promise<void>, stream: keyof typeof streams = "reports") {
    if (client.status() !== "live") return;
    streams[stream] = streams[stream].then(send).catch(error => {
      if (!(error instanceof TransportError)) throw error;
      // HTTPS can break while the live connection stays up.
      if (stream === "uploads" && client.status() === "live") setTimeout(() => schedule(send, stream), 1000);
    });
    return streams[stream];
  }

  function enqueue(report: Saved) {
    void schedule(() => forward(report), "upload" in report ? "uploads" : "reports");
  }

  async function backlog(pending: boolean) {
    gatewayPending = pending;
    const flags = { assetId, gatewayPending, fieldlinkPending };
    const reply = await client.request({ type: "backlog", requestId: randomUUID(), ...flags });
    if (reply.type === "refused") throw Error(reply.reason);
    console.log(JSON.stringify({ event: "backlog", at: new Date().toISOString(), ...flags }));
  }

  function send({ file, receivedAt, ...report }: Saved) {
    if (!("upload" in report)) return client.request({ ...report, requestId: randomUUID() });
    const { bytes, ...fields } = report.upload;
    return client.upload({ ...fields, assetId, requestId: randomUUID() }, bytes);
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
    const trace = { run, at: new Date().toISOString(), receivedAt, forwardedAt, assetId, reportId };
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
      const receivedAt = new Date().toISOString();
      const pending = prepare(report, assetId, receivedAt);
      if (!pending) return;
      const file = nextFile();
      const entry = { run: client.run, gatewayId: client.session.id, assetId, receivedAt, report };
      if ("upload" in report) {
        const bytes = Buffer.from(report.upload.bytes).toString("base64");
        save(file, { ...entry, report: { ...report, upload: { ...report.upload, bytes } } });
      } else save(file, entry);
      const saved = { ...pending, file, receivedAt };
      waiting.add(saved);
      countThread(report);
      enqueue(saved);
    },
    async fieldlink(pending: boolean) {
      if (fieldlinkPending === pending) return;
      fieldlinkPending = pending;
      await schedule(() => backlog(waiting.size > 0));
    },
    resume() {
      const batch = replay(waiting);
      void schedule(() => backlog(batch.length > 0));
      for (const report of batch) enqueue(report);
    },
  };
}

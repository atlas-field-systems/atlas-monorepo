import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { AssetEnd, Assignment, Declaration, FieldlinkModule, Gateway, Report, Work } from "./index.js";

const position = { latitude: 35, longitude: -81 };
const first = "2026-01-01T00:00:01.000Z";
const last = "2026-01-01T00:00:02.000Z";
const order: Work = {
  tasks: [
    { id: "T1", action: { command: "move-to", position } },
    { id: "T2", action: { command: "return-home" } },
  ],
  cancellations: [], requestedSettings: { pause: true },
};

function reports(thread: number): Report[] {
  return [
    { reportId: "old", measurement: { report: "position", position, measuredAt: first } },
    { reportId: "battery", measurement: { report: "battery", percentage: 41, measuredAt: last } },
    { reportId: "new", measurement: { report: "position", position: { ...position, latitude: 36 }, measuredAt: last } },
    { reportId: "camera", measurement: { report: "camera", measuredAt: last,
      orientation: { bearing: 87, elevation: 12 }, horizontalFov: 60, verticalFov: 40 } },
    { reportId: "pause", measurement: { report: "setting", measuredAt: last, setting: "pause", value: true } },
    { reportId: "sighting", measurement: { report: "observation", sourceId: "A1", thread, observedAt: last,
      classification: { kind: "vehicle" }, sensor: "camera",
      location: { form: "point", position, uncertainty: { latitudeError: 3, longitudeError: 2 } } } },
    { reportId: "waiting", queue: { taskIds: ["T1", "T2"], effectiveAt: first } },
    { reportId: "running", update: { taskId: "T1", state: "running", eventTime: first } },
    { reportId: "queue", queue: { taskIds: ["T2"], effectiveAt: last } },
    { reportId: "cancel", update: { taskId: "T1", state: "cancelled", eventTime: last } },
    { reportId: "file", upload: { name: "survey.bin", note: "Sample", bytes: new Uint8Array([0, 255, 128]) } },
  ];
}

// Supply the two ends as an author would configure them in the field.
// Drive the exchange by observed events, without sleeps or a Core connection.
export async function checkFieldlink(
  module: FieldlinkModule, options: Record<string, string>, join: (asset: Declaration) => Promise<AssetEnd>,
) {
  for (const option of module.options) {
    assert.ok(option.name && option.label && options[option.name], "Missing Fieldlink option or label");
  }
  const link = module.default(options);
  const declaration: Declaration = {
    name: "Scout", availableCommands: ["move-to", "return-home"],
    description: { type: "rover", reports: ["position", "camera", "battery", "observation", "setting"],
      commands: ["move-to", "return-home"], settings: ["pause"], limits: {} },
  };
  let assignment: Assignment = { run: first, assetId: "A1", lastThread: 7 };
  const changes = new EventEmitter();
  async function until(done: () => boolean) {
    while (!done()) await once(changes, "change");
  }
  const received: Report[] = [];
  const sources = new Set<string>();
  const registrations: { id: string; asset: Declaration; previous?: Assignment }[] = [];
  const contacts: string[] = [];
  const backlog: { pending: boolean; count: number }[] = [];
  let healthy = false;
  let available: Declaration["availableCommands"] | undefined;
  const gateway: Gateway = {
    async health(value) { healthy = value; },
    async register(id, asset, previous) {
      registrations.push(structuredClone({ id, asset, previous }));
      return assignment;
    },
    async contact(id, status) {
      sources.add(id);
      contacts.push(status);
      changes.emit("change");
    },
    async availability(id, commands) {
      sources.add(id);
      available = commands;
      changes.emit("change");
    },
    async backlog(id, pending) {
      sources.add(id);
      backlog.push({ pending, count: received.length });
      changes.emit("change");
    },
    async report(id, report) {
      sources.add(id);
      received.push(structuredClone(report));
      changes.emit("change");
    },
  };

  await link.start(gateway);
  try {
    assert.ok(module.type, "Missing Fieldlink type");
    assert.ok(healthy, "Fieldlink did not report healthy");
    const asset = await join(structuredClone(declaration));
    const work = asset.work[Symbol.asyncIterator]();
    await until(() => contacts.includes("yes"));
    const localId = registrations[0].id;
    assert.ok(localId);
    assert.deepEqual(registrations[0].asset, declaration);
    assert.deepEqual(asset.assignment, assignment);
    assert.equal(asset.nextThread(), 8);
    const diagnostics = Object.values(link.diagnostics());
    assert.ok(diagnostics.length, "Missing Fieldlink diagnostics");
    for (const diagnostic of diagnostics)
      assert.ok(diagnostic.description && diagnostic.value !== undefined, "Incomplete diagnostic");
    for (const setting of Object.values(link.settings))
      assert.ok(setting.description && setting.value !== undefined && typeof setting.requiresRestart === "boolean");

    asset.availability(["return-home"]);
    await until(() => !!available);
    assert.deepEqual(available, ["return-home"]);
    async function deliver(expected: Work) {
      link.send(localId, structuredClone(expected));
      assert.deepEqual((await work.next()).value, expected, "Expected the complete queue, cancellations and settings");
    }
    await deliver(order);
    await deliver({ ...order, cancellations: ["T1"] });

    // Produce reports after disconnection but before the next assignment is issued.
    await link.stop();
    assert.equal(contacts.at(-1), "no");
    const batch = reports(asset.nextThread());
    for (const report of batch) asset.report(structuredClone(report));
    backlog.length = 0;
    await link.start(gateway);
    const resumed = work.next();
    await until(() => contacts.at(-1) === "yes" && backlog.some(e => e.pending) && !backlog.at(-1)?.pending);
    link.send(localId, order);
    assert.deepEqual((await resumed).value, order);
    assert.equal(registrations[1].id, localId);
    assert.deepEqual(registrations[1].previous, assignment);
    assert.deepEqual(contacts, ["yes", "no", "yes"]);
    const end = backlog.find(e => !e.pending)!;
    assert.ok(end.count > 0 && end.count === received.length, "Ended catch-up too early");
    for (const expected of batch) {
      const actual = received.find(r => r.reportId === expected.reportId);
      assert.ok(actual, "Lost report " + expected.reportId);
      assert.deepEqual(actual, expected);
    }
    const ids = received.map(report => report.reportId);
    for (const [latest, earlier] of [["new", "old"], ["queue", "waiting"], ["cancel", "running"]])
      assert.ok(ids.indexOf(latest) < ids.indexOf(earlier), "Expected " + latest + " before " + earlier);

    assignment = { run: last, assetId: "A2", lastThread: 0 };
    link.reset();
    await until(() => contacts.at(-1) === "no");
    asset.report({ reportId: "closed", queue: { effectiveAt: first, taskIds: ["T2"] } });
    const fresh = work.next();
    await until(() => contacts.at(-1) === "yes");
    const empty = { tasks: [], requestedSettings: {}, cancellations: [] };
    link.send(localId, empty);
    assert.deepEqual((await fresh).value, empty);
    assert.deepEqual(asset.assignment, assignment);
    assert.equal(asset.nextThread(), 1);
    available = undefined;
    asset.availability([]);
    await until(() => !!available);
    assert.deepEqual([...sources], [localId]);
    assert.ok(!received.some(r => r.reportId === "closed"), "Report crossed Runs");
  } finally {
    await link.stop();
  }
}

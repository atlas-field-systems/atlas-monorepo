import { once } from "node:events";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntry } from "@atlas-field-systems/api";
import { connect, login, resume, ValidationError } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";
import { capture } from "./capture.js";

const desk = { kind: "interface", deviceId: "private-device", name: "Control" };
const input = { requestId: "upload", name: "📷.bin", note: "first" };
const bytes = Uint8Array.of(0, 255, 13, 10, 128, 42);
async function open(t, url, identity) {
  const client = await connect(url, identity);
  t.after(client.close);
  return client;
}
test("Open Interface shares metadata on arrival and fetches original bytes separately", async (t) => {
  const { url } = await fixture(t).start();
  const writer = await open(t, url, desk);
  const reader = await open(t, url, { ...desk, deviceId: "reader" });
  const changed = Promise.withResolvers();
  reader.watchObject("F1", (record) => changed.resolve([record, reader.object("F1")]));
  assert.deepEqual(await writer.upload(input, bytes), {
    type: "accepted",
    requestId: "upload",
    objectId: "F1",
  });
  const event = (await reader.activity()).find((e) => e.type === "fileUploaded");
  assert.deepEqual(event.actor, writer.session);
  const file = {
    id: "F1",
    name: input.name,
    note: "first",
    attribution: { createdBy: desk.deviceId, createdAt: event.decidedAt },
  };
  assert.deepEqual(await changed.promise, [file, file]);
  assert.deepEqual((await open(t, url, { ...desk, deviceId: "late" })).picture().objects, [file]);
  assert.deepEqual(await reader.download("F1"), bytes);
  const gateway = await open(t, url, { kind: "gateway", name: "North" });
  assert.deepEqual(gateway.object("F1"), {
    id: "F1",
    name: input.name,
    note: "first",
    createdAt: event.decidedAt,
  });
  assert.deepEqual(await gateway.download("F1"), bytes);
});

const normal = { mode: "normal", initialAdmin: { username: "chief", password: "test secret" } };
async function sign(t, url, username) {
  const token = await login(url, username, normal.initialAdmin.password);
  const client = await resume(url, username + " tablet", token);
  t.after(client.close);
  return client;
}
const ask = (client, type, fields = {}) => client.request({ type, requestId: type, ...fields });
const asset = {
  name: "Scout",
  description: { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} },
  availableCommands: [],
};
for (const mode of ["open", "normal"])
  test(
    mode +
      " Gateway may upload only for its own Asset, with no Interface identities in operational records",
    async (t) => {
      const frames = capture(t);
      const f = fixture(t);
      const { url } = await f.start(true, mode === "normal" ? normal : {});
      const admin =
        mode === "normal"
          ? await sign(t, url, "chief")
          : await open(t, url, { ...desk, deviceId: "A1" });
      async function gateway(name) {
        const key =
          mode === "normal"
            ? (await ask(admin, "createKey", { kind: "gateway", label: name })).key
            : undefined;
        return open(t, url, { kind: "gateway", name, ...(key ? { key } : {}) });
      }
      const north = await gateway("North");
      const south = await gateway("South");
      const { assetId } = await ask(north, "register", { asset });
      assert.equal(assetId, "A1");
      for (const [peer, metadata] of [
        [north, input],
        [south, { ...input, assetId }],
        [admin, { ...input, assetId }],
        [north, { ...input, assetId: "A99" }],
      ])
        assert.equal((await peer.upload(metadata, bytes)).type, "refused");
      assert.equal((await admin.upload(input, bytes)).objectId, "F1");
      assert.equal((await north.upload({ ...input, assetId }, bytes)).objectId, "F2");
      const events = (await admin.activity()).filter((e) => e.object);
      assert.equal(events.length, 2);
      assert.deepEqual(events[1].actor, north.session);
      assert.equal(events[1].source, assetId);
      assert.deepEqual(events[1].object.attribution, {
        createdBy: assetId,
        createdAt: events[1].decidedAt,
      });
      const fresh = await gateway("West");
      for (const peer of [south, fresh]) {
        assert.deepEqual(
          peer.picture().objects,
          events.map(({ object, decidedAt }, i) => ({
            id: object.id,
            name: input.name,
            note: "first",
            createdAt: decidedAt,
            ...(i ? { assetId } : {}),
          })),
        );
        assert.deepEqual(await peer.download("F1"), bytes);
        assert.deepEqual(await peer.download("F2"), bytes);
        await assert.rejects(peer.activity(), /403/);
      }
      const objectId = "F2";
      for (const type of ["replaceFileNote", "deleteFile"])
        assert.equal((await ask(north, type, { objectId })).type, "refused");
      assert.equal(
        (await ask(admin, "replaceFileNote", { objectId, note: "reviewed" })).type,
        "accepted",
      );
      assert.deepEqual(admin.object(objectId).attribution, events[1].object.attribution);
      assert.equal((await ask(admin, "deleteFile", { objectId })).type, "accepted");
      const late = await gateway("East");
      for (const peer of [north, late])
        assert.deepEqual(peer.object(objectId), {
          id: objectId,
          assetId,
          createdAt: events[1].decidedAt,
          deletedAt: admin.object(objectId).deletedAt,
        });
      const path = url + "/runs/" + admin.run + "/objects";
      assert.equal((await fetch(path, { method: "POST" })).status, 401);
      if (mode === "normal") assert.equal((await fetch(path + "/F1")).status, 401);
      assert.doesNotMatch(
        JSON.stringify(frames.slice(1)),
        /chief|tablet|Control|attribution|createdBy|actor|username/,
      );
      const entries = readFileSync(join(f.data, admin.run + ".jsonl"), "utf8")
        .trim()
        .split("\n")
        .map(JSON.parse);
      assert.ok(entries.every(isEntry));
      assert.deepEqual(
        entries.filter((e) => e.object),
        (await admin.activity()).filter((e) => e.object),
      );
      assert.doesNotMatch(JSON.stringify(entries), /secret|token|ticket|password|Bearer/i);
    },
  );

test("Operators and Admins edit each other's files, Observers read, and deletion retains credit", async (t) => {
  const frames = capture(t);
  const f = fixture(t);
  const { url } = await f.start(true, normal);
  const admin = await sign(t, url, "chief");
  for (const [username, role] of [
    ["pat", "operator"],
    ["lee", "observer"],
  ])
    assert.equal(
      (
        await ask(admin, "createAccount", {
          username,
          role,
          password: normal.initialAdmin.password,
        })
      ).type,
      "accepted",
    );
  const operator = await sign(t, url, "pat");
  const reader = await sign(t, url, "lee");
  const { key } = await ask(admin, "createKey", { kind: "gateway", label: "North" });
  const gateway = await open(t, url, { kind: "gateway", name: "North", key });
  const seen = [],
    shared = [];
  reader.watchObject("F1", (o) => seen.push(o));
  gateway.watchObject("F1", (o) => shared.push(o));
  assert.equal((await reader.upload(input, bytes)).type, "refused");
  const { objectId } = await operator.upload(input, bytes);
  assert.equal(objectId, "F1");
  assert.equal((await admin.upload(input, bytes)).objectId, "F2");
  assert.deepEqual(await reader.download(objectId), bytes);
  for (const client of [gateway, reader]) {
    assert.equal(
      (await ask(client, "replaceFileNote", { objectId, note: "blocked" })).type,
      "refused",
    );
    assert.equal((await ask(client, "deleteFile", { objectId })).type, "refused");
  }
  assert.equal(
    (await ask(admin, "replaceFileNote", { objectId, note: "second" })).objectId,
    objectId,
  );
  assert.equal(
    (await ask(operator, "replaceFileNote", { objectId, note: "last" })).objectId,
    objectId,
  );
  const fresh = await sign(t, url, "lee");
  const { attribution } = reader.object(objectId);
  assert.equal(attribution.createdBy, "pat");
  assert.equal(fresh.object("F2").attribution.createdBy, "chief");
  const record = { id: objectId, name: input.name, attribution };
  assert.deepEqual(fresh.object(objectId), { ...record, note: "last" });
  assert.equal((await ask(admin, "replaceFileNote", { objectId })).objectId, objectId);
  assert.deepEqual(await reader.download(objectId), bytes);
  assert.equal((await ask(admin, "deleteFile", { objectId })).objectId, objectId);
  assert.equal((await ask(operator, "deleteFile", { objectId: "F2" })).objectId, "F2");
  assert.equal(
    (await ask(operator, "replaceFileNote", { objectId, note: "late" })).type,
    "refused",
  );
  await assert.rejects(reader.download(objectId), /404/);
  await assert.rejects(gateway.download(objectId), /404/);
  await ask(gateway, "service");
  const events = (await reader.activity()).filter((e) => e.object?.id === objectId);
  assert.deepEqual(
    events.map((e) => [e.type, e.actor.username]),
    [
      ["fileUploaded", "pat"],
      ["fileNoteReplaced", "chief"],
      ["fileNoteReplaced", "pat"],
      ["fileNoteReplaced", "chief"],
      ["fileDeleted", "chief"],
    ],
  );
  assert.equal(events[0].decidedAt, attribution.createdAt);
  const deleted = { id: objectId, attribution, deletedAt: events.at(-1).decidedAt };
  assert.deepEqual(seen, [
    ...["first", "second", "last"].map((note) => ({ ...record, note })),
    record,
    deleted,
  ]);
  assert.deepEqual(
    events.map((e) => e.object),
    seen,
  );
  assert.deepEqual(
    shared,
    seen.map(({ attribution, ...file }) => ({ ...file, createdAt: attribution.createdAt })),
  );
  assert.doesNotMatch(JSON.stringify(frames[3]), /chief|pat|tablet|attribution|createdBy|actor/);
  const entries = readFileSync(join(f.data, admin.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.ok(entries.every(isEntry));
  assert.deepEqual(
    entries.filter((e) => e.object?.id === objectId),
    events,
  );
});

test("Restart restores edited and deleted Objects, Run end archives both originals and continues F IDs", async (t) => {
  const f = fixture(t);
  const first = await f.start();
  const writer = await open(t, first.url, desk);
  const north = await open(t, first.url, { kind: "gateway", name: "North" });
  const { assetId } = await ask(north, "register", { asset });
  const { run } = writer;
  await north.upload({ ...input, assetId }, bytes);
  await writer.upload(input, Uint8Array.of(5));
  await ask(writer, "replaceFileNote", { objectId: "F1", note: "updated" });
  await ask(writer, "deleteFile", { objectId: "F2" });
  const events = (await writer.activity()).filter((e) => e.object);
  const picture = writer.picture().objects;
  writer.close();
  north.close();
  const { url } = await f.restart();
  const restored = await open(t, url, desk);
  assert.equal(restored.run, run);
  assert.deepEqual(restored.picture().objects, picture);
  assert.deepEqual(
    (await restored.activity()).filter((e) => e.object),
    events,
  );
  assert.deepEqual(await restored.download("F1"), bytes);
  await assert.rejects(restored.download("F2"), /404/);
  const south = await open(t, url, { kind: "gateway", name: "South" });
  assert.equal(south.object("F1").assetId, assetId);
  assert.equal(south.object("F1").note, "updated");
  assert.equal(south.object("F2").deletedAt, picture[1].deletedAt);
  assert.equal((await restored.upload(input, bytes)).objectId, "F3");
  assert.equal((await ask(restored, "endRun", { run })).type, "accepted");
  restored.close();
  south.close();
  const fresh = await open(t, url, desk);
  assert.notEqual(fresh.run, run);
  assert.equal(fresh.object("F1"), undefined);
  assert.equal(
    (await fresh.activity()).some((e) => e.object),
    false,
  );
  await assert.rejects(fresh.download("F1"), /404/);
  assert.equal((await fetch(url + "/runs/" + run + "/objects/F1")).status, 404);
  assert.equal((await fresh.upload(input, bytes)).objectId, "F4");
  const folder = join(f.data, "archives", run);
  const archived = readFileSync(join(folder, run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.ok(archived.every(isEntry));
  assert.deepEqual(archived.filter((e) => e.object).slice(0, 4), events);
  assert.deepEqual(readFileSync(join(folder, "uploads", "F1")), Buffer.from(bytes));
  assert.deepEqual(readFileSync(join(folder, "uploads", "F2")), Buffer.from([5]));
});

test("Client and Core reject forged credit, invalid text and file paths before mutation", async (t) => {
  const { url } = await fixture(t).start();
  const client = await open(t, url, desk);
  const raw = new WebSocket(url.replace("https", "wss"));
  t.after(() => raw.close());
  await once(raw, "open");
  const snapshot = once(raw, "message");
  raw.send(JSON.stringify({ ...desk, deviceId: "raw", type: "connect", version: 1 }));
  const { uploadToken } = JSON.parse((await snapshot)[0].data);
  async function post(metadata) {
    const body = new FormData();
    body.set("metadata", JSON.stringify(metadata));
    body.set("content", new Blob([bytes]));
    return fetch(url + "/runs/" + client.run + "/objects", {
      method: "POST",
      headers: { Authorization: "Bearer " + uploadToken },
      body,
    });
  }
  for (const fields of [{ attribution: { createdBy: "other" } }, { id: "F9" }, { note: "\0" }]) {
    assert.equal((await post({ ...input, ...fields })).status, 400);
    await assert.rejects(client.upload({ ...input, ...fields }, bytes), ValidationError);
  }
  const closed = once(raw, "close");
  raw.close();
  await closed;
  assert.equal((await post(input)).status, 401);
  await assert.rejects(client.download(".."), ValidationError);
  assert.equal((await client.upload(input, bytes)).objectId, "F1");
});

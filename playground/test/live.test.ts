import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setDefaultCACertificates } from "node:tls";
import { connect } from "@atlas-field-systems/client";
import { attach } from "../client.ts";
import { serve } from "../control.ts";
import { clear, empty, twoRovers, type Action, type Frame, type Link } from "../model.ts";

test("an agent compares both cuts against the public Atlas API and replaces the Run", async (t) => {
  const app = await serve();
  const api = attach(app.url, "Field agent");
  const stream = api.watch()[Symbol.asyncIterator]();
  let frame: Frame;
  const feed = (async () => {
    for (;;) {
      const item = await stream.next();
      if (item.done) return;
      frame = item.value;
    }
  })();
  const ended = feed.catch((error) => assert.match(error.message, /terminated/));
  t.after(async () => {
    await app.close();
    await ended;
  });
  const wait = (check: () => void | Promise<void>) => t.waitFor(check, { timeout: 18000 });
  const local = (key: string) => frame.rovers.find((r) => r.key === key)!;
  const atCore = (key: string) => frame.core.picture.assets.find((a) => a.id === local(key).assignment?.assetId)!;
  const act = async (action: Action) => {
    const receipt = await api.act(frame.run, action);
    assert.equal(receipt.applied, true, JSON.stringify(receipt));
    await wait(() =>
      assert.ok(frame.recent.some((e) => e.item.source === "control" && e.item.receipt.id === receipt.id)),
    );
  };
  await wait(() => assert.equal(atCore("mule").contact.status, "yes"));
  await wait(() => assert.equal(atCore("scout").contact.status, "yes"));
  const first = frame!.run;
  const scout = atCore("scout").id;
  const mule = atCore("mule").id;
  setDefaultCACertificates([readFileSync(app.ca, "utf8")]);
  const desk = await connect(
    frame!.interfaceUrl,
    { kind: "interface", name: "Script", deviceId: "script" },
    { signal: AbortSignal.timeout(5000) },
  );
  t.after(() => desk.close());
  const present = async () => {
    const reply = await desk.request({ type: "devices", requestId: crypto.randomUUID() });
    assert.ok("devices" in reply);
    return reply.devices.some((d) => d.name === "Jordan" && d.contact.status === "yes");
  };
  await act({ kind: "join", name: "Jordan" });
  assert.ok(await present());
  await act({ kind: "leave", name: "Jordan" });
  await wait(async () => assert.equal(await present(), false));
  const trail = async (id: string) => (await desk.trail(id)).points;
  const auto = await desk.request({
    type: "command",
    requestId: crypto.randomUUID(),
    assetId: mule,
    action: { command: "return-home" },
  });
  assert.ok("taskId" in auto);
  await wait(() => assert.equal(desk.task(auto.taskId)?.execution.state, "running"));
  await wait(() => assert.equal(desk.task(auto.taskId)?.execution.state, "done"));
  await wait(() => assert.deepEqual(desk.asset(mule)?.queue?.taskIds, []));
  console.log("Mule automatically ran and completed Return home through North", auto.taskId);

  const rover = "scout";
  await act({ kind: "mode", rover, mode: "manual" });
  const field: Link = { kind: "field", rover };
  const uplink: Link = { kind: "uplink", gateway: "north" };
  const gatewayReceipt = async (reportId: string) => {
    const find = () => frame.recent.find((e) => e.item.source === "gateway" && e.item.reportId === reportId)?.item;
    await wait(() => assert.ok(find()));
    const handoff = find();
    assert.ok(handoff?.source === "gateway");
    return handoff.receivedAt;
  };
  const move = async (longitude: number) => {
    const position = { latitude: 35.01, longitude };
    const sent = Date.now();
    await act({ kind: "move", rover, position });
    const fix = frame.recent.findLast(
      (e) => e.item.source === "rover" && e.item.key === rover && e.item.position?.longitude === longitude,
    )?.item;
    assert.ok(fix?.source === "rover");
    return { position, sent, reportId: fix.reportId };
  };
  const delayMs = 120;
  await act({ kind: "profile", profile: { link: field, up: { ...clear, delayMs }, down: clear } });
  const delayed = await move(-81.003);
  const elapsed = Date.parse(await gatewayReceipt(delayed.reportId)) - delayed.sent;
  assert.ok(elapsed >= delayMs - 1);
  console.log("Scout move to North with upstream delay", delayMs, "ms, observed", elapsed, "ms");
  await wait(() =>
    assert.ok(
      frame.measurements.some((m) => m.link.kind === "field" && m.link.rover === rover && m.up.bytesPerSecond > 0),
    ),
  );
  for (const link of [field, uplink]) {
    const reply = await desk.request({
      type: "command",
      requestId: crypto.randomUUID(),
      assetId: scout,
      action: { command: "return-home" },
    });
    assert.equal(reply.type, "accepted");
    assert.ok("taskId" in reply);
    const task = reply.taskId;
    await wait(() => assert.equal(local(rover).received?.tasks[0]?.id, task));
    await act({ kind: "confirm", rover, order: [task] });
    await act({ kind: "start", rover, task });
    await wait(() => assert.equal(desk.task(task)?.execution.state, "running"));
    await act({ kind: "cut", link });
    await wait(() => assert.equal(desk.asset(scout)?.contact.status, "no"));
    assert.equal(desk.status(), "live");
    const shared = link.kind === "uplink";
    assert.equal(desk.asset(mule)?.contact.status, shared ? "no" : "yes");
    const prior = (await trail(scout)).length;
    const other = (await trail(mule)).length;
    const { position, reportId: positionId } = await move(shared ? -81.1 : -81.2);
    await act({ kind: "fail", rover, task, reason: "Wheel stuck" });
    assert.equal(local(rover).latest.at(-1)?.state, "failed");
    const failure = frame!.recent.findLast((e) => e.item.source === "rover" && e.item.update?.taskId === task);
    assert.ok(failure?.item.source === "rover");
    const { reportId } = failure.item;
    await wait(() => assert.notDeepEqual(local(rover).position, position));
    assert.equal(desk.task(task)?.execution.state, "running");
    assert.equal((await trail(scout)).length, prior);
    if (shared) assert.equal((await trail(mule)).length, other);
    else await wait(async () => assert.ok((await trail(mule)).length > other));
    await act({ kind: "restore", link });
    await wait(() => assert.equal(desk.task(task)?.execution.state, "failed"));
    await wait(() => assert.deepEqual(desk.asset(scout)?.queue?.taskIds, []));
    await wait(() => assert.equal(desk.asset(scout)?.catchingUp, false));
    await wait(async () =>
      assert.ok(
        (await trail(scout)).some(
          ({ measurement: m }) => m.report === "position" && m.position.longitude === position.longitude,
        ),
      ),
    );
    const movedAt = await gatewayReceipt(positionId);
    const failedAt = await gatewayReceipt(reportId);
    const restored = frame!.recent.find(
      (e) =>
        e.item.source === "control" && e.item.action.kind === "restore" && e.item.action.link.kind === link.kind,
    )!;
    assert.equal(movedAt < restored.at, shared);
    assert.equal(failedAt < restored.at, shared);
    console.log(
      link.kind,
      task,
      "recovered offline Position and failure, Gateway receipt",
      movedAt,
      failedAt,
      "restore",
      restored.at,
    );
  }
  await act({ kind: "cut", link: field });
  await act({ kind: "cut", link: uplink });
  await wait(() => assert.equal(desk.asset(mule)?.contact.status, "no"));
  await act({ kind: "restore", link: uplink });
  await wait(() => assert.equal(desk.asset(mule)?.contact.status, "yes"));
  await wait(() => assert.equal(desk.asset(scout)?.contact.status, "no"));
  assert.deepEqual(frame!.cuts, [field]);
  await act({ kind: "restore", link: field });
  await wait(() => assert.equal(desk.asset(scout)?.contact.status, "yes"));
  console.log("Overlapping cuts restored separately");
  const saved = frame!.setup;
  assert.equal(saved.profiles[0].up.delayMs, delayMs);
  await act({ kind: "load", setup: empty });
  await act({ kind: "addGateway", gateway: { key: "ridge", name: "Ridge" } });
  await act({ kind: "addRover", rover: { ...saved.rovers[0], via: "ridge" } });
  await wait(() => assert.equal(atCore("scout").contact.status, "yes"));
  assert.equal(frame!.core.picture.gateways[0].name, "Ridge");
  assert.notEqual(frame!.run, first);
  assert.equal((await api.act(first, { kind: "load", setup: twoRovers })).applied, false);
  await act({
    kind: "load",
    setup: { ...saved, rovers: saved.rovers.map((r) => ({ ...r, staged: r.key === "scout" })) },
  });
  await wait(() => assert.equal(atCore("mule").id, "A1"));
  assert.equal(local(rover).assignment, undefined);
  await act({ kind: "connect", rover });
  await wait(() => assert.equal(atCore(rover).id, "A2"));
  await act({ kind: "disconnect", rover });
  await wait(() => assert.equal(atCore(rover).contact.status, "no"));
  await act({ kind: "connect", rover });
  await wait(() => assert.equal(atCore(rover).contact.status, "yes"));
});

// Disposable controls for comparing a real Asset path with a direct Gateway client.
import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "@atlas-field-systems/client";
import { lab, expect } from "../../test/integration/lab.js";
import {
  browsers,
  button,
  fixes,
  map,
  order,
  parity,
  place,
  queue,
  reading,
} from "../../test/integration/parity.js";

test("Browser and agent take turns controlling a moving Scout", async (t) => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const screen = await field.open();
  const { page } = screen;
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  await map(page, "Scout");
  await button(page, "Return home").click();
  await order(scout, ["T1"]);
  await queue(page, ["T1"], []);
  const task = () => desk.task("T1").execution?.state;
  const actions = {
    Accept: () => scout.do("confirm"),
    Start: () => scout.do("start"),
    Disconnect: () => scout.do("disconnect"),
    Move: () => scout.do("drive", 1),
    Fail: () => scout.do("fail", "Wheel stuck"),
    Restore: () => scout.do("reconnect"),
  };
  const events = [];
  const control = async (actor, action) => {
    await actions[action]();
    events.push([actor, action]);
  };
  const panel = await page.context().newPage();
  await panel.exposeFunction("control", (action) => control("browser", action));
  await panel.exposeFunction("events", () => events);
  await panel.setContent(
    Object.keys(actions)
      .map((action) => '<button onclick="control(this.textContent)">' + action + "</button>")
      .join("") +
      '<output></output><script>setInterval(async()=>document.querySelector("output").innerText=JSON.stringify(await events()),100)</script>',
  );
  const click = async (name) => {
    await button(panel, name).click();
    await panel.locator("output").getByText(name).waitFor();
  };
  await click("Accept");
  await queue(page, ["T1"]);
  await control("agent", "Start");
  await panel.locator("output").getByText("Start").waitFor();
  await reading(page, "Task", "Return home T1");
  await scout.receipt();
  const start = Date.now();
  await click("Disconnect");
  await expect("Asset contact", () => desk.asset(scout.id).contact.status, "no");
  console.log("Explicit disconnect to observer, ms", Date.now() - start);
  await reading(page, "Contact", "Lost");
  await control("agent", "Move");
  await control("agent", "Fail");
  assert.equal(task(), "running");
  await reading(page, "Position", place(fixes(scout)[0].position));
  console.log("Offline", {
    asset: scout.record.findLast((e) => e.update).update.state,
    core: task(),
    interfacePosition: place(fixes(scout)[0].position),
    actualPosition: place(fixes(scout)[1].position),
  });
  await click("Restore");
  await expect("failure delivered", task, "failed");
  await reading(page, "Contact", "Via North");
  await reading(page, "Position", place(fixes(scout)[1].position));
  await queue(page, []);
  await parity(field, scout);
  await browsers(desk, screen);
  console.log("Recovered", { events, task: task(), trail: (await desk.trail(scout.id)).points.length });
});

test("A direct Gateway client can report a new fix despite declaring lost contact", async (t) => {
  const field = await lab(t);
  const north = await connect(field.url, { kind: "gateway", name: "Direct" });
  t.after(() => north.close());
  const request = (data) => north.request({ ...data, requestId: crypto.randomUUID() });
  const { assetId } = await request({
    type: "register",
    asset: {
      name: "Scout",
      description: {
        type: "rover",
        reports: ["position"],
        commands: [],
        settings: [],
        limits: {},
      },
      availableCommands: [],
    },
  });
  const { page } = await field.open();
  for (const [status, latitude] of [
    ["yes", 35.9],
    ["no", 35.901],
  ]) {
    assert.equal((await request({ type: "contact", assetId, status })).type, "accepted");
    const position = { latitude, longitude: -81.88 };
    const reply = await request({
      type: "report",
      reportId: status,
      assetId,
      measurement: { report: "position", measuredAt: new Date().toISOString(), position },
    });
    assert.equal(reply.type, "accepted");
    if (status === "yes") await map(page, "Scout");
    else await reading(page, "Contact", "Lost");
    await reading(page, "Position", place(position));
    console.log({ status, latitude, core: reply.type, seenInChrome: true });
  }
});

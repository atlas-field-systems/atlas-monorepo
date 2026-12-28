import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export function untilGateway(desk, matches, id = "G1") {
  const current = desk.gateway(id);
  if (current && matches(current)) return Promise.resolve(current);
  return new Promise(resolve => {
    const stop = desk.watchGateway(id, gateway => {
      if (!matches(gateway)) return;
      stop();
      resolve(gateway);
    });
  });
}

export function request(desk, action) {
  return desk.request({ type: "manageGateway", requestId: crypto.randomUUID(), gatewayId: "G1", action });
}

export async function outcomes(desk, id) {
  return (await desk.activity()).filter(e => e.managementId === id).map(e => e.outcome);
}

export async function result(desk, id) {
  assert.ok(id);
  while (true) {
    const events = await outcomes(desk, id);
    if (events.length > 1) {
      assert.deepEqual(events[0], { status: "relayed" });
      return events[1];
    }
    await delay(30);
  }
}

export async function edit(desk, target, setting, value) {
  const reply = await request(desk, { type: "edit", target, setting, value });
  assert.equal(reply.type, "accepted", reply.reason);
  return result(desk, reply.managementId);
}

import test from "node:test";
import assert from "node:assert/strict";
import { clear, twoRovers, type Rover } from "../model.ts";
import { editedSetup, parseSetup, request } from "../setup.ts";

test("export includes edited behavior but excludes live movement, cuts, assignments and credentials", () => {
  const mode = editedSetup(twoRovers, { kind: "mode", rover: "scout", mode: "manual" });
  const link = { kind: "field", rover: "scout" } as const;
  const tuned = editedSetup(mode, {
    kind: "profile",
    profile: { link, up: { ...clear, delayMs: 90 }, down: clear },
  });
  const moved = editedSetup(tuned, { kind: "move", rover: "scout", position: { latitude: 0, longitude: 0 } });
  const cut = editedSetup(moved, { kind: "cut", link });
  const loaded = parseSetup({
    ...cut,
    rovers: cut.rovers.map((r) => ({ ...r, assignment: {}, credential: "private" })),
  });
  assert.deepEqual(loaded, tuned);
  assert.equal(loaded.rovers[0]?.mode, "manual");
  assert.equal(loaded.profiles[0]?.up.delayMs, 90);
  assert.equal(twoRovers.rovers[0].mode, "auto");
});
test("reject invalid edits before replacing the field", () => {
  assert.throws(() => parseSetup({ ...twoRovers, gateways: [] }), /Unknown Gateway/);
  assert.throws(() => editedSetup(twoRovers, { kind: "addRover", rover: twoRovers.rovers[0] }), /unique key/);
  assert.throws(() =>
    request.parse({ actor: "test", run: "run", action: { kind: "fail", rover: "scout", task: "T1" } }),
  );
});

test("saved devices keep their type and initial altitude, without live reports or Plugin access", () => {
  const device = { ...twoRovers.rovers[1], type: "quadcopter" as const, key: "pilot", name: "Pilot" };
  assert.throws(() => editedSetup(twoRovers, { kind: "addRover", rover: device }), /altitude/);
  const pilot: Rover = { ...device, route: [{ ...device.route[0], altitude: 100 }] };
  const setup = editedSetup(twoRovers, { kind: "addRover", rover: pilot });
  const sensor = { ...pilot, key: "lens", name: "Lens", type: "sensor" as const };
  const saved = editedSetup(setup, { kind: "addRover", rover: sensor });
  const live = editedSetup(saved, { kind: "battery", rover: pilot.key, percentage: 33 });
  assert.deepEqual(parseSetup(editedSetup(live, { kind: "patrol", connected: true })), saved);
  assert.deepEqual(saved.rovers.slice(2), [pilot, sensor]);
});

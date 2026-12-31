import assert from "node:assert/strict";
import test from "node:test";
import { replay } from "../dist/sdk/replay.js";

test("catch-up forwards the newest Task report first and leaves conflicting outcomes to Core", () => {
  const failed = {
    reportId: "first",
    update: { taskId: "T1", state: "failed", reason: "blocked", eventTime: "2026-12-25T10:00:10.000Z" },
  };
  const done = {
    reportId: "second",
    update: { taskId: "T1", state: "done", eventTime: "2026-12-25T10:00:12.000Z" },
  };
  assert.deepEqual(replay([failed, done]), [done, failed]);
});

test("a slower battery reading reaches the live picture before gaps in the Position trail", () => {
  const first = {
    reportId: "fix", measurement: {
      report: "position", position: { latitude: 35, longitude: 2 }, measuredAt: "2026-12-25T10:00:10.000Z",
    },
  };
  const last = {
    reportId: "correction", measurement: {
      report: "position", position: { latitude: 36, longitude: 2 }, measuredAt: "2026-12-25T10:00:12.000Z",
    },
  };
  const battery = {
    reportId: "battery", measurement: { report: "battery", percentage: 41, measuredAt: "2026-12-25T10:00:01.000Z" },
  };
  const batch = replay([first, last, battery]);
  assert.deepEqual(new Set(batch.slice(0, 2)), new Set([last, battery]));
  assert.deepEqual(batch.slice(2), [first]);
});

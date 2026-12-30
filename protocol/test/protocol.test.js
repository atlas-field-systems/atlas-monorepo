import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import Ajv from "ajv/dist/2020.js";
import { addProtocolKeywords } from "@atlas-field-systems/protocol/ajv";
import formats from "ajv-formats";
import * as atlas from "@atlas-field-systems/protocol";
import schema from "@atlas-field-systems/protocol/protocol.json" with { type: "json" };

const read = (path) => JSON.parse(readFileSync(new URL("../" + path, import.meta.url)));
const examples = {
  asset: "Asset",
  commands: "Command",
  gateway: "GatewayAdmin",
  "geo-feature": "GeoFeature",
  locations: "Location",
  object: "ObjectMetadata",
  observations: "Observation",
  "plugin-job": "PluginJob",
  plugin: "Plugin",
  task: "Task",
};

for (const dir of ["examples", "components"]) {
  for (const file of readdirSync(new URL("../" + dir, import.meta.url))) {
    const name = file.slice(0, -5);
    const data = read(dir + "/" + file);
    if (name === "track") continue; // The owner has deferred Track design.
    const type = dir === "examples" ? examples[name] : name[0].toUpperCase() + name.slice(1);
    test(dir + "/" + file, () => {
      const validate = atlas["is" + type];
      for (const record of Array.isArray(data) ? data : [data]) {
        assert(validate(record), JSON.stringify(validate.errors));
      }
    });
  }
}

const asset = read("examples/asset.json");
const task = read("examples/task.json");
const [sighting] = read("examples/observations.json");
const failed = read("invalid/task-update.json");

test("Core can reference the same Position definition from another schema", () => {
  const ajv = new Ajv({ allowUnionTypes: true });
  formats(ajv);
  addProtocolKeywords(ajv);
  ajv.addSchema(schema);
  const validate = ajv.compile({ $ref: schema.$id + "#/$defs/Position" });
  assert(validate(task.action.position));
  assert(!validate(read("invalid/command.json").position));
});

test("a rover can declare and report just Position, including zero", () => {
  assert(
    atlas.isDescription({ type: "rover", commands: [], reports: ["position"], settings: [], limits: {} }),
  );
  assert(
    atlas.isReport({
      report: "position",
      measuredAt: failed.eventTime,
      position: { latitude: 0, longitude: 0 },
    }),
  );
  for (const change of [
    { type: "boat" },
    { commands: ["fly"] },
    { reports: ["fuel"] },
    { settings: ["speed"] },
    { limits: { speed: 1 } },
  ]) {
    assert(!atlas.isDescription({ ...asset.description, ...change }));
  }
  assert(!atlas.isAsset({ ...asset, gatewayId: "G1" }));
  assert(atlas.isAssetSetting({ setting: "pause", value: false }));
  assert(!atlas.isAssetSetting({ setting: "pause", value: "off" }));
});

test("the operational Gateway rejects both levels of Admin settings", () => {
  const { settings, fieldlink, ...gateway } = read("examples/gateway.json");
  const { settings: linkSettings, ...link } = fieldlink;
  const shared = { ...gateway, fieldlink: link };
  assert(atlas.isGateway(shared));
  assert(!atlas.isGateway({ ...shared, settings }));
  assert(!atlas.isGateway({ ...shared, fieldlink: { ...link, settings: linkSettings } }));
  assert(!atlas.isGatewayAdmin(shared));
});

test("the Command, Task, confirmed queue and running report agree", () => {
  assert.deepEqual(task.action, read("examples/commands.json")[0]);
  assert(!atlas.isCommand(read("invalid/command.json")));
  assert(atlas.isCommand({ command: "takeoff" }));
  assert(!atlas.isCommand({ command: "land", altitude: 1 }));
  assert.equal(task.assetId, asset.id);
  assert.equal(task.id, asset.queue.taskIds[0]);
  assert.equal(task.id, asset.running.taskId);
  assert(atlas.isTaskUpdate(asset.running));
  assert(atlas.isConfirmedQueue({ ...asset.queue, taskIds: [] }));
  assert(!atlas.isConfirmedQueue(read("invalid/queue.json")));
});

test("Asset updates, Tasks and Plugin Jobs allow different states", () => {
  assert(!atlas.isTaskUpdate(failed));
  assert(atlas.isTaskUpdate({ ...failed, reason: "Unreachable" }));
  for (const state of ["done", "cancelled"]) assert(atlas.isTaskUpdate({ ...failed, state }));
  for (const state of ["pending", "queued"]) assert(!atlas.isTaskUpdate({ ...failed, state }));
  const queued = { ...task.execution, state: "queued" };
  assert(atlas.isExecution(queued));
  assert(!atlas.isPluginJobExecution(queued));
});

test("a minimal sighting needs no motion or confidence, and cannot carry SIDC or expiry", () => {
  const minimal = read("invalid/observation.json");
  assert(!atlas.isObservation(minimal));
  delete minimal.classification.sidc;
  assert(atlas.isReport(minimal));
  assert(!atlas.isObservation({ ...minimal, staleAt: failed.eventTime }));
  assert(!atlas.isObservation({ ...sighting, confidence: 1.01 }));
  assert(!atlas.isObservation({ ...sighting, observedAt: "2026-02-30T02:00:00.000Z" }));
  assert(!atlas.isObservation({ ...sighting, observedAt: "2026-12-25T02:00:00Z" }));
});

test("measurements preserve units, error axes and coordinate order", () => {
  const [position, battery, camera] = asset.reports;
  assert(!atlas.isReport({ ...position, heading: 360 }));
  assert(atlas.isReport({ ...battery, percentage: 0 }));
  assert(!atlas.isReport({ ...battery, percentage: 101 }));
  assert(atlas.isReport({ ...camera, horizontalFov: 210 }));
  assert(!atlas.isLocation({ ...sighting.location, uncertainty: { latitudeError: 3 } }));
  assert(!atlas.isLocation({ ...sighting.location, uncertainty: { latitudeError: 3, longitudeError: -1 } }));
  assert(atlas.isCoordinate([120, 35]));
  assert(!atlas.isCoordinate([35, 120]));
  assert(!atlas.isObjectMetadata({ ...read("examples/object.json"), location: sighting.location }));
});

test("each definition exports a validator and failures explain the field", () => {
  for (const name of Object.keys(schema.$defs)) {
    assert.equal(typeof atlas["is" + name], "function", name);
  }
  assert(!atlas.isPosition({ latitude: 91, longitude: 0 }));
  assert.equal(atlas.isPosition.errors[0].instancePath, "/latitude");
});

test("Plugin Job options and record references match the example Plugin", () => {
  const plugin = read("examples/plugin.json");
  const job = read("examples/plugin-job.json");
  const declaration = plugin.pluginJobTypes.find((item) => item.type === job.type);
  assert.equal(job.pluginId, plugin.id);
  assert.deepEqual(Object.keys(job.options).sort(), declaration.options.map((o) => o.name).sort());
  assert(!atlas.isPluginOption({ name: "limit", label: "Limit", kind: "number", default: "50" }));
  assert(
    !atlas.isPluginJob({
      ...job,
      target: {
        type: "LineString",
        coordinates: [
          [1, 2],
          [3, 4],
        ],
      },
    }),
  );
});

test("the asset ID stays on its Gateway and position errors stay on their measurement", () => {
  assert(read("examples/gateway.json").assetIds.includes(asset.id));
  assert(atlas.isLocation(read("examples/locations.json")[1]));
  const [, bearing] = read("examples/locations.json");
  assert(!atlas.isLocation({ ...bearing, uncertainty: { distanceError: 3 } }));
  assert(!atlas.isPosition({ ...asset.reports[0].position, latitudeError: 1 }));
});

test("every polygon ring closes, including holes in nested records", () => {
  const outer = [[0, 0], [5, 0], [5, 5], [0, 0]];
  const hole = [[2, 1], [3, 1], [3, 2], [2, 1]];
  const polygon = { type: "Polygon", coordinates: [outer, hole] };
  const result = { label: "Area", colour: "blue", geometry: polygon };
  assert(atlas.isWorkingResult(result));
  for (const ring of [outer, hole]) {
    const last = ring.pop();
    for (const end of [[1, 4], null, []]) {
      ring.push(end);
      assert(!atlas.isPolygon(polygon));
      assert(!atlas.isWorkingResult(result));
      ring.pop();
    }
    ring.push(last);
  }
});

test("Job options, labels and diagnostic values share Unicode text rules", () => {
  const job = read("examples/plugin-job.json");
  for (const [text, valid] of [["🛰\tline\r\n", true], ["bad\u0001", false], ["\ud800", false], ["\udfff", false]]) {
    assert.equal(atlas.isPluginJob({ ...job, options: { nameFilter: text } }), valid);
    assert.equal(atlas.isDiagnostic({ description: "Signal", value: text }), valid);
    assert.equal(atlas.isDiagnostic({ description: text, value: 1 }), valid);
    assert.equal(atlas.isWorkingResult({ label: text, colour: "blue", geometry: { type: "Point", coordinates: [1, 2] } }), valid);
  }
});

test("failed updates and stored executions require a nonblank reason", () => {
  for (const reason of ["", " \n\t", "blocked"]) {
    const execution = { state: "failed", eventTime: failed.eventTime, reason, cancelRequested: false };
    assert.equal(atlas.isTaskUpdate({ ...failed, reason }), !!reason.trim());
    assert.equal(atlas.isExecution(execution), !!reason.trim());
    assert.equal(atlas.isPluginJobExecution(execution), !!reason.trim());
  }
});

test("a bearing gives elevation and its margin together", () => {
  const [, flat] = read("examples/locations.json");
  const uncertainty = { bearingError: 4, elevationError: 3 };
  for (const elevation of [-90, -12, 0, 90])
    assert(atlas.isLocation({ ...flat, elevation, uncertainty }));
  for (const invalid of [
    { elevation: -12 }, { uncertainty },
    { elevation: 91, uncertainty }, { elevation: -91, uncertainty },
    { elevation: 0, uncertainty: { ...uncertainty, elevationError: -1 } },
  ]) assert(!atlas.isLocation({ ...flat, ...invalid }));
});

import { connect } from "@atlas-field-systems/client";
import { isPoint } from "@atlas-field-systems/protocol";

export async function inspect() {
  const desk = await connect(location.origin, {
    kind: "interface",
    deviceId: "chrome",
    name: "Browser",
  });
  const initial = desk.asset("A1");
  window.pictures = [];
  desk.watchPicture(() => window.pictures.push(desk.picture()));
  const late = Promise.withResolvers();
  const changed = Promise.withResolvers();
  desk.watchLateReport("A1", late.resolve);
  desk.watchAsset("A1", changed.resolve);
  async function history() {
    const { measurement } = await late.promise;
    const marker = desk.asset("A1");
    const past = await desk.assetAt("A1", measurement.measuredAt);
    const trail = await desk.trail("A1");
    const { longitude, latitude } = past.reports[0].position;
    const point = { type: "Point", coordinates: [longitude, latitude] };
    if (!isPoint(point)) throw Error("Invalid GeoJSON point");
    return { initial, marker, measurement, past, point, trail };
  }
  function nextStatus() {
    return new Promise((resolve) => {
      const stop = desk.watchStatus((status) => {
        stop();
        resolve({ status, asset: desk.asset("A1") });
      });
    });
  }
  async function work() {
    const { taskId } = await desk.request({
      type: "command",
      requestId: "land",
      assetId: "A1",
      action: { command: "land" },
    });
    await desk.request({
      type: "setting",
      requestId: "pause",
      assetId: "A1",
      setting: { setting: "pause", value: true },
    });
    const asset = desk.asset("A1");
    return {
      order: asset.wantedQueue,
      task: desk.task(taskId),
      requested: asset.requestedSettings,
      history: await desk.workHistory("A1"),
    };
  }
  async function observeConfirmation() {
    await desk.request({
      type: "command",
      requestId: "second",
      assetId: "A1",
      action: { command: "land" },
    });
    const observations = [];
    const confirmed = Promise.withResolvers();
    function record() {
      observations.push(desk.picture());
      if (observations.length === 3) confirmed.resolve(observations);
    }
    desk.watchTask("T1", record);
    desk.watchTask("T2", record);
    desk.watchAsset("A1", record);
    window.confirmed = confirmed.promise;
    return desk.picture().tasks;
  }
  return {
    async transfer() {
      const changed = Promise.withResolvers();
      const stop = desk.watchObject("F1", changed.resolve);
      const { objectId } = await desk.upload(
        { requestId: "sample", name: "sample.bin" },
        Uint8Array.of(0, 128, 255),
      );
      const record = await changed.promise;
      stop();
      return { record, bytes: [...(await desk.download(objectId))] };
    },
    async mark(point) {
      const feature = { label: "Fix", geometry: point, colour: "blue" };
      const { featureId } = await desk.request({ type: "createFeature", requestId: "pin", feature });
      const changes = [];
      const stop = desk.watchFeature(featureId, (record) => changes.push(record));
      await desk.request({ type: "deleteFeature", requestId: "remove", featureId });
      stop();
      return { changes, history: await desk.featureHistory(featureId) };
    },
    followThread() {
      const next = Promise.withResolvers();
      const stop = desk.watchObservation("A1", 12, (sighting) => {
        stop();
        next.resolve(sighting);
      });
      window.sighting = next.promise;
    },
    sightings: () => desk.sightings("A1", 12),
    inspectRun: () => desk.request({ type: "inspectRun", requestId: "inspect" }),
    endRun: (run) => desk.request({ type: "endRun", requestId: "end", run }),
    async staleWork() {
      if (!desk.asset("A1").staleWork)
        await new Promise((resolve) => {
          const stop = desk.watchAsset("A1", (asset) => {
            if (asset.staleWork) {
              stop();
              resolve();
            }
          });
        });
      // Heartbeats advance the fixture clock while Chrome starts.
      const loss = (await desk.activity()).findLast(
        (event) => event.type === "contact" && event.source === "A1" && event.status === "no",
      );
      const { asset, tasks } = await desk.stateAt("A1", loss.receivedAt);
      return { live: desk.asset("A1"), historical: asset, tasks };
    },
    async replace() {
      const reply = await desk.request({
        type: "command",
        requestId: "replace",
        assetId: "A1",
        action: { command: "land" },
        doItNow: true,
      });
      return {
        reply,
        outstanding: desk.outstandingCancellations("A1"),
        targets: (await desk.workHistory("A1")).at(-1).targets,
      };
    },
    observeConfirmation,
    work,
    history,
    next: changed.promise,
    nextStatus,
    close: desk.close,
  };
}

export { connect, login, resume, logout } from "@atlas-field-systems/client";

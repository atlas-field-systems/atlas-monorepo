import { connect } from "@atlas-field-systems/client";
import declaration from "../../../protocol/examples/plugin.json" with { type: "json" };
import sightings from "../../../protocol/examples/observations.json" with { type: "json" };
const { ATLAS_CORE, ATLAS_SETTINGS, ATLAS_INSTALLATION_ID, ATLAS_API_KEY } = process.env;
const settings = JSON.parse(ATLAS_SETTINGS);
console.error("Worker stderr", ATLAS_API_KEY ?? "open");
const worker = await connect(ATLAS_CORE, {
  kind: "plugin",
  name: settings.name,
  pluginJobTypes: declaration.pluginJobTypes,
  ...(ATLAS_API_KEY ? { key: ATLAS_API_KEY } : { installationId: ATLAS_INSTALLATION_ID }),
});
const id = worker.session.id;
const thread = worker.lastThread + 1;
worker.watchJob("J1", (job) => {
  if (job.pluginId === id && job.execution.state === "pending")
    void worker.request({
      type: "reportJob",
      requestId: "accept",
      jobId: job.id,
      state: "running",
      eventTime: new Date().toISOString(),
    });
});
const reply = await worker.request({
  type: "observe",
  requestId: "first",
  reportId: "first",
  measurement: { ...sightings[0], sourceId: id, thread },
});
console.log(
  JSON.stringify({
    id,
    thread,
    observed: reply.type,
    jobs: (worker.picture().jobs ?? [])
      .filter((j) => j.pluginId === id)
      .map((j) => [j.id, j.execution.state]),
    settings,
    local: !!ATLAS_INSTALLATION_ID,
    keyed: !!ATLAS_API_KEY,
  }),
);

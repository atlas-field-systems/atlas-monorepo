import { connect, login } from "@atlas-field-systems/client";
import { readFileSync, writeFileSync } from "node:fs";
const url = "https://127.0.0.1:8443";
const normal = process.env.MODE === "normal";
const identity = normal
  ? { token: await login(url, "admin", readFileSync("/fixture/password", "utf8")) }
  : { deviceId: "desk" };
const desk = await connect(url, { kind: "interface", name: "Desk", ...identity });
if (normal) {
  const reply = await desk.request({
    type: "createKey",
    requestId: "key",
    kind: "plugin",
    label: "Radar",
  });
  writeFileSync("/fixture/program", reply.key, { mode: 0o600 });
} else if (!process.argv[2]) {
  console.log(
    desk
      .picture()
      .jobs.map((job) => job.execution.state)
      .join(","),
  );
} else {
  const started = Promise.withResolvers();
  desk.watchJob("J1", (job) => {
    if (job.execution.state === "running") started.resolve();
  });
  for (const requestId of ["first", "second"]) {
    const reply = await desk.request({
      requestId,
      type: "startJob",
      pluginId: process.argv[2],
      jobType: "watch-entrance",
      target: { type: "Point", coordinates: [0, 1] },
      options: {},
    });
    console.log(reply.jobId);
  }
  await started.promise;
}
desk.close();

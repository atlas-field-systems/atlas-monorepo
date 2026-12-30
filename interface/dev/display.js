// A second screen on the same Run, so there is another device to look at. It comes back 20 seconds after someone disconnects it.
import { randomUUID } from "node:crypto";
import { connect } from "@atlas-field-systems/client";

const deviceId = randomUUID();
async function join() {
  const desk = await connect(process.argv[2], { kind: "interface", name: "Wall display", deviceId });
  desk.watchStatus(status => { if (status === "closed") setTimeout(join, 20_000); });
}
await join();

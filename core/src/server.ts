import assert from "node:assert/strict";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import { once } from "node:events";
import { rmSync, readFileSync } from "node:fs";
import { isCreateAccountRequest, isResetPasswordRequest } from "@atlas-field-systems/api";
import * as z from "zod/mini";
import { server } from "./config.js";
import { startCore } from "./index.js";

const runControl = z.discriminatedUnion("type", [
  z.object({ type: z.literal("inspectRun") }),
  z.looseObject({ type: z.literal("endRun"), stop: z.boolean() }),
]);

async function main() {
  const { mode, port, interfaces } = server.parse(JSON.parse(process.env.ATLAS_CONFIG!));
  const tls = () => ({
    cert: readFileSync("/tls/machine.pem", "utf8"),
    key: readFileSync("/tls/machine.key"),
  });
  const core = await startCore({
    data: "/data",
    mode,
    port,
    interfaces,
    listenOnNetwork: true,
    ...tls(),
  });
  process.on("SIGHUP", () => core.reloadCertificate(tls()));
  const path = "/data/admin.sock";
  rmSync(path, { force: true });
  process.umask(0o077);
  const local = createServer(async (req, res) => {
    try {
      const change = await json(req);
      assert(change !== null);
      const command = runControl.safeParse(change);
      if (command.success) {
        if (command.data.type === "inspectRun") return res.end(JSON.stringify(core.inspectRun()));
        const { run, stop } = command.data;
        assert(typeof run === "string");
        await core.endRun(run, { stop });
        if (stop) {
          local.close();
          console.log(new Date().toISOString(), "Core stopped");
          return res.end(() => process.exit());
        }
        return res.end();
      }
      if (
        mode === "normal" &&
        (isResetPasswordRequest(change) ||
          (isCreateAccountRequest(change) && change.role === "admin"))
      )
        return res.end(core.recover(change));
    } catch {
      res.statusCode = 409;
      return res.end("Local request failed. Check the active Run.");
    }
    res.statusCode = 400;
    res.end("Invalid local request");
  });
  local.listen(path);
  await once(local, "listening");
  console.log(new Date().toISOString(), "Core ready", mode, port);
  process.on("SIGTERM", async () => {
    await core.close();
    console.log(new Date().toISOString(), "Core stopped");
    process.exit();
  });
}
void main();

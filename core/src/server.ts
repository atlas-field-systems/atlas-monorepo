import { createServer } from "node:http";
import { once } from "node:events";
import { rmSync, readFileSync } from "node:fs";
import { isCreateAccountRequest, isResetPasswordRequest } from "@atlas-field-systems/api";
import { startCore } from "./index.js";

async function main() {
  const { mode, port, interfaces } = JSON.parse(process.env.ATLAS_CONFIG!);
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
    let body = "";
    for await (const chunk of req) body += chunk;
    try {
      const change = JSON.parse(body);
      if (change.type === "inspectRun") return res.end(JSON.stringify(core.inspectRun()));
      if (change.type === "endRun" && typeof change.stop === "boolean") {
        await core.endRun(change.run, { stop: change.stop });
        if (change.stop) {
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

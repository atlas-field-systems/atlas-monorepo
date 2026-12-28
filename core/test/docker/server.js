import { startCore } from "@atlas-field-systems/core";
import { readFileSync, mkdirSync } from "node:fs";
async function main() {
  const mode = process.env.MODE;
  const data = "/fixture/" + mode;
  mkdirSync(data, { recursive: true });
  const core = await startCore({
    data,
    mode,
    listenOnNetwork: true,
    port: 8443,
    cert: readFileSync("/fixture/ca", "utf8"),
    key: readFileSync("/fixture/key"),
    initialAdmin:
      mode === "normal"
        ? { username: "admin", password: readFileSync("/fixture/password", "utf8") }
        : undefined,
  });
  process.on("SIGTERM", async () => {
    await core.close();
    process.exit();
  });
  console.log("ready");
}
main();

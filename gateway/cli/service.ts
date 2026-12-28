import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function service(dir: string) {
  const id = createHash("sha256").update(dir).digest("hex").slice(0, 16);
  const unit = "atlas-gateway-" + id + ".service";
  const path = join(dir, unit);
  const log = join(dir, "gateway.log");
  function system(...args: string[]) {
    execFileSync("systemctl", ["--user", ...args], { stdio: "pipe" });
  }
  function logs() {
    return readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  }
  function install() {
    const quote = (value: string) => JSON.stringify(value.replaceAll("%", "%%"));
    const cli = [process.execPath, process.argv[1], "serve", dir].map(quote).join(" ");
    const address = process.env.ATLAS_IP_INTERFACE;
    writeFileSync(log, "", { mode: 0o600 });
    writeFileSync(path, `[Unit]
Description=Atlas Gateway

[Service]
Type=notify
NotifyAccess=all
ExecStart=:${cli}
${address ? "Environment=" + quote("ATLAS_IP_INTERFACE=" + address) : ""}
StandardOutput=append:${log.replaceAll("%", "%%")}
UMask=0077
`, { mode: 0o600 });
  }
  function start() {
    system("link", path);
    try {
      system("start", unit);
    } catch (error) {
      const last = logs().at(-1);
      if (last?.error) throw Error(last.error);
      throw error;
    }
  }
  return { unit, install, start, stop: () => system("stop", unit), logs };
}

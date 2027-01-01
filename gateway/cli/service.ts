import * as z from "zod/mini";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function service(dir: string) {
  const id = createHash("sha256").update(dir).digest("hex").slice(0, 16);
  const unit = "atlas-gateway-" + id + ".service";
  const path = join(dir, unit);
  const log = join(dir, "gateway.log");
  function system(...args: string[]) {
    return execFileSync("systemctl", ["--user", ...args], { stdio: "pipe", encoding: "utf8" }).trim();
  }
  const row = z.looseObject({ at: z.string(), event: z.string(), error: z.optional(z.string()) });
  function logs() {
    return readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => row.parse(JSON.parse(line)));
  }
  function install() {
    const quote = (value: string) => JSON.stringify(value.replaceAll("%", "%%"));
    const cli = [process.execPath, process.argv[1]!, "serve", dir].map(quote).join(" ");
    const address = process.env.ATLAS_IP_INTERFACE;
    writeFileSync(log, "", { mode: 0o600 });
    writeFileSync(path, `[Unit]
Description=Atlas Gateway
StartLimitIntervalSec=0

[Service]
Type=notify
NotifyAccess=all
Restart=on-failure
RestartSec=1s
RestartPreventExitStatus=78
ExecStart=:${cli}
Environment=${quote("ATLAS_HOME=" + dirname(dirname(dir)))}
${address ? "Environment=" + quote("ATLAS_IP_INTERFACE=" + address) : ""}
StandardOutput=append:${log.replaceAll("%", "%%")}
UMask=0077

[Install]
WantedBy=default.target
`, { mode: 0o600 });
  }
  function start() {
    system("link", path);
    try {
      system("start", unit);
      return system("show", unit, "-p", "StatusText", "--value");
    } catch (error) {
      const last = logs().at(-1);
      if (last?.error) throw Error(last.error);
      throw error;
    }
  }
  function boot(action: string | undefined) {
    if (action === "enable") {
      const linger = execFileSync("loginctl", ["show-user", String(process.getuid!()), "-p", "Linger", "--value"], { encoding: "utf8" });
      if (linger.trim() !== "yes") throw Error("Run loginctl enable-linger for this account before enabling startup at boot.");
      system("enable", path);
    } else if (action === "disable") system("disable", unit);
    else throw Error("Expected boot enable NAME or boot disable NAME");
    return { unit, enabled: action === "enable" };
  }
  return { unit, install, start, stop: () => system("stop", unit), logs, boot };
}

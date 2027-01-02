import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

export function boot(home: string, action: string | undefined) {
  const name = "atlas-core.service";
  if (action === "enable") {
    const quote = (value: string) => JSON.stringify(value.replaceAll("%", "%%"));
    const cli = [process.execPath, process.argv[1]!].map(quote).join(" ");
    writeFileSync(
      "/etc/systemd/system/" + name,
      `[Unit]
Description=Atlas Core and enabled Plugins
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=${quote("ATLAS_HOME=" + home)}
ExecStart=${cli} start
ExecStop=${cli} stop

[Install]
WantedBy=multi-user.target
`,
    );
    execFileSync("systemctl", ["daemon-reload"]);
  } else if (action !== "disable") throw Error("Expected boot enable or disable");
  execFileSync("systemctl", [action, name], { stdio: "pipe" });
  return { message: "Boot startup " + action + "d", enabled: action === "enable" };
}

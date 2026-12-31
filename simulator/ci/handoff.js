import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { github } from "./github.js";

export function handoff(api, common, requested) {
  const run = api.latestNight();
  if (!run) return;
  const marker = join(common, "atlas-announced-" + run.id);
  if (!requested && existsSync(marker)) return;
  const artifact = api.artifacts(run.id).find(a => a.name === "overnight-failures" && !a.expired);
  if (!artifact || run.conclusion === "success") return;
  const summary = api.read(artifact.id, "summary.json");
  if (!requested) {
    try { writeFileSync(marker, String(run.id), { flag: "wx" }); }
    catch (error) { if (error.code === "EEXIST") return; throw error; }
  }
  return { ...summary, run: run.html_url, evidence: run.html_url + "/artifacts/" + artifact.id };
}

if (import.meta.main) {
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim();
  const requested = process.argv.includes("--request");
  const report = handoff(github("atlas-field-systems/atlas-monorepo"), common, requested);
  if (report) console.log(JSON.stringify(report, null, 2));
  else if (requested) console.log("No failure artifact on the latest completed night.");
}

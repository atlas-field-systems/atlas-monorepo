import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const revision = process.env.GITHUB_SHA;
const failures = [];
const read = path => JSON.parse(readFileSync(path, "utf8"));
mkdirSync("evidence", { recursive: true });
for (const path of globSync("evidence/*/attempt-*/plan.json")) {
  const result = join(dirname(path), "result.json");
  const outcome = existsSync(result) ? read(result) : {};
  if (outcome.passed) {
    rmSync(dirname(path), { recursive: true });
    continue;
  }
  const plan = read(path);
  failures.push({
    scenario: plan.name,
    check: outcome.error?.split("\n")[0] ?? "Scenario stopped before recording a result",
    impact: plan.kind === "endurance" ? "Repeated outages may leave operators with stale work or missing history."
      : "The operator and the Asset may disagree about work or reported state.",
    replay: "npm run simulator -- --replay " + path,
    evidence: dirname(path),
  });
}
if (!failures.length) failures.push({
  scenario: "Overnight job", check: "Job failed outside a recorded scenario",
  impact: "Overnight coverage is incomplete. See the job log.",
});
writeFileSync("evidence/summary.json", JSON.stringify({ revision, failures }, null, 2));

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  replay: { type: "string" }, seconds: { type: "string", default: "300" }, seed: { type: "string" }, endurance: { type: "boolean" },
} });
if (!values.replay) {
  const { batch } = await import("./random.js");
  await batch(values.endurance ? "endurance" : "random", Number(values.seconds), values.seed && Number(values.seed));
} else {
  const plan = JSON.parse(readFileSync(values.replay, "utf8"));
  if (plan.kind === "fixed") fixed(plan);
  else await (await import("./random.js")).replay(plan);
}

function fixed(plan) {
  if (!["field", "flight", "recovery", "system", "work", "first"].includes(plan.file)) throw Error("Unknown fixed plan");
  const path = plan.file === "first" ? "simulator/first.test.js" : "test/integration/" + plan.file + ".test.js";
  const result = spawnSync(process.execPath, ["--test", "--test-timeout=300000", "--test-reporter=tap",
    "--test-name-pattern=^" + RegExp.escape(plan.name) + "$", path], { encoding: "utf8" });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.status !== 0 || !/^# pass 1$/m.test(result.stdout)) throw Error("Replay did not pass " + plan.name);
}

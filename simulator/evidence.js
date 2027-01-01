import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { version } from "@atlas-field-systems/api";
import { AsyncLocalStorage } from "node:async_hooks";

export const current = new AsyncLocalStorage();
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const redact = (key, value) => /password|token|ticket|credential|secret|privateKey|authorization/i.test(key) ? undefined : value;

export function evidence(plan) {
  const root = process.env.ATLAS_EVIDENCE ?? "simulator/dist";
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "attempt-"));
  let sequence = 0;
  function record(source, event) {
    const entry = { sequence: ++sequence, captured: new Date().toISOString(), source, event };
    appendFileSync(join(dir, "timeline.jsonl"), JSON.stringify(entry, redact) + "\n");
  }
  function save(file, value) {
    writeFileSync(join(dir, file), JSON.stringify(value, redact, 2) + "\n");
  }
  const replay = "npm run simulator -- --replay " + join(dir, "plan.json");
  save("plan.json", plan);
  record("scenario", { revision, api: version, node: process.version, platform: process.platform, plan });
  return { dir, record, save, replay, plan, pages: [], errors: [] };
}

export async function attempt(plan, run, deadline) {
  const proof = evidence(plan);
  proof.deadline = deadline ?? Infinity;
  const { pages, dir, record, save, replay } = proof;
  return current.run(proof, async () => {
    let failure, timer;
    try {
      const exercise = async () => {
        await run();
        await proof.check?.();
      };
      if (deadline) {
        const timeout = new Promise((_, reject) => {
          // Leave time to persist evidence and stop the field inside the job budget.
          timer = setTimeout(() => {
            const error = Error("Scenario exceeded the batch budget before recovery");
            proof.errors.push(error);
            reject(error);
          }, deadline - performance.now() - 2000);
        });
        await Promise.race([exercise(), timeout]);
      } else await exercise();
      if (proof.errors.length) throw proof.errors[0];
    } catch (error) {
      failure = error;
    } finally {
      clearTimeout(timer);
      await Promise.all(pages.filter(p => !p.isClosed()).map(async (page, index) => {
        try {
          await page.screenshot({ path: join(dir, "screen-" + index + ".png"), timeout: 5000 });
        } catch (error) { record("screenshot", error.message); }
      }));
      function result(error) {
        save("result.json", { revision, scenario: plan.name, replay, passed: !error,
          expected: error?.expected ?? (error && "All scenario checks pass"),
          actual: error?.actual ?? error?.message, error: error?.stack });
      }
      failure ??= proof.errors[0];
      const beforeClose = failure;
      if (beforeClose) result(beforeClose);
      try { await proof.close?.(); } catch (error) { failure ??= error; }
      failure ??= proof.errors[0];
      if (!beforeClose) result(failure);
      console.log(plan.name, failure ? "FAIL" : "PASS", dir);
      if (failure) {
        console.error(replay);
        throw failure;
      }
    }
  });
}

export function scenario(file) {
  return (name, run) => test(name, t => attempt({ kind: "fixed", file, name }, () => run(t)));
}

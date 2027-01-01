import { createHash } from "node:crypto";

export const fixed = Array.from({ length: 5 }, (_, i) => "Fake Assets through all three programs, " + (i + 1) + " of 5");
export const required = [...fixed, "Simulator randomized", "Simulator replays"];

export function verdict(jobs) {
  const blocked = [];
  for (const name of required) {
    const results = jobs.filter(job => job.name === name);
    if (!results.length || results.some(job => job.conclusion !== "success")) blocked.push(name);
  }
  return blocked;
}

export function planId(plan) {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex");
}

export function attemptsFor(api, runId) {
  const artifacts = api.artifacts(runId);
  const indexes = artifacts.filter(a => a.name.startsWith("simulator-plans-"));
  const attempts = indexes.map(a => api.read(a.id, "index.json"));
  // Evidence can survive a failed index upload. Recover failed plans, never infer a pass.
  for (const artifact of artifacts.filter(a => a.name.startsWith("simulator-evidence-"))) {
    const index = artifact.name.replace("simulator-evidence-", "simulator-plans-");
    if (!indexes.some(a => a.name === index)) attempts.push({ failed: api.failedPlans(artifact.id) });
  }
  return attempts;
}

// Process revisions oldest first. A retry on a failed revision cannot erase its failure.
export function outstanding(revisions) {
  const pending = new Map();
  for (const { sha, attempts } of revisions) {
    for (const { passed = [] } of attempts)
      for (const id of passed) if (pending.get(id)?.sha !== sha) pending.delete(id);
    for (const { failed } of attempts)
      for (const plan of failed) pending.set(planId(plan), { sha, plan });
  }
  return [...pending.values()].map(p => p.plan);
}

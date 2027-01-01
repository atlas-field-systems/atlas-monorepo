import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { github } from "./github.js";
import { attemptsFor, outstanding, planId, verdict } from "./history.js";

const json = file => JSON.parse(readFileSync(file, "utf8"));
const { GITHUB_REPOSITORY, GITHUB_EVENT_PATH, GITHUB_RUN_ID, GITHUB_STEP_SUMMARY, ATLAS_EVIDENCE } = process.env;
const api = github(GITHUB_REPOSITORY);

function history() {
  const { pull_request: pr } = json(GITHUB_EVENT_PATH);
  const runs = api.list("workflows/checks.yml/runs?event=pull_request&branch=" + encodeURIComponent(pr.head.ref), "workflow_runs");
  return runs.filter(run => run.pull_requests.some(p => p.number === pr.number) ||
    (!run.pull_requests.length && run.head_repository?.id === pr.head.repo.id && run.created_at >= pr.created_at))
    .sort((a, b) => a.run_number - b.run_number);
}

function gate() {
  const runs = history();
  const current = runs.find(r => String(r.id) === GITHUB_RUN_ID);
  if (!current) throw Error("Missing current workflow run");
  const blocked = new Set();
  for (const run of runs.filter(r => r.head_sha === current.head_sha)) {
    const jobs = api.list("runs/" + run.id + "/jobs?filter=all", "jobs");
    for (const name of verdict(jobs)) blocked.add(name);
  }
  if (!blocked.size) {
    const passed = new Set(attemptsFor(api, current.id).flatMap(index => index.passed ?? []));
    for (const plan of requested(runs, current))
      if (!passed.has(planId(plan))) blocked.add("Unverified replay of " + plan.name);
  }
  const seconds = Math.ceil((Date.now() - Date.parse(current.created_at)) / 1000);
  appendFileSync(GITHUB_STEP_SUMMARY, "Time from queue to revision decision including setup and retries " + seconds + " s\n");
  if (blocked.size) throw Error("Blocked revision " + current.head_sha + ". Missing or unsuccessful jobs across attempts: " + [...blocked].join(", "));
}

function requested(runs, current) {
  const previous = runs.filter(r => r.run_number < current.run_number && r.head_sha !== current.head_sha);
  return outstanding(previous.map(run => ({ sha: run.head_sha, attempts: attemptsFor(api, run.id) })));
}

function collect() {
  const runs = history();
  const current = runs.find(r => String(r.id) === GITHUB_RUN_ID);
  if (!current) throw Error("Missing PR run history");
  const plans = requested(runs, current);
  mkdirSync("dist/replays", { recursive: true });
  plans.forEach((plan, i) => writeFileSync("dist/replays/" + i + ".json", JSON.stringify(plan)));
  console.log(plans.length + " distinct outstanding plans");
}

function replay() {
  for (const file of globSync("dist/replays/*.json")) {
    const result = spawnSync(process.execPath, ["simulator/run.js", "--replay", file], { stdio: "inherit" });
    if (result.status !== 0) process.exitCode = 1;
  }
}

function index() {
  const failed = [], passed = [];
  for (const file of globSync(join(ATLAS_EVIDENCE, "attempt-*/plan.json"))) {
    const plan = json(file);
    const result = join(dirname(file), "result.json");
    if (!existsSync(result) || !json(result).passed) failed.push(plan);
    else if (process.env.REPLAY === "true") passed.push(planId(plan));
  }
  if (failed.length || passed.length) {
    mkdirSync("dist", { recursive: true });
    writeFileSync("dist/index.json", JSON.stringify({ failed, passed }));
  }
}
({ gate, collect, replay, index })[process.argv[2]]();

import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { clear } from "@atlas-field-systems/simulation/asset";
import { connect } from "@atlas-field-systems/client";
import { attempt, current } from "./evidence.js";
import { expect, lab, same } from "./lab.js";

// Save the choices themselves. Replays do not depend on the generator staying unchanged.
export function generate(kind, seed = randomInt(1, 2147483647)) {
  let state = seed;
  const pick = choices => choices[(state = state * 16807 % 2147483647) % choices.length];
  const point = () => ({ latitude: 35.9 + pick([1, 2, 3, 4]) / 1000, longitude: -81.88 + pick([1, 2, 3]) / 1000 });
  const conditions = () => ({
    delayMs: pick([5, 15, 50]), jitterMs: pick([0, 3]), rateKbps: pick([64, 512, 1024]), lossPercent: pick([0, 1, 2]),
  });
  return {
    plan: { kind, name: kind + " " + seed, seed, rounds: [] },
    next() {
      const rover = pick(["scout", "mule"]);
      const link = pick([{ kind: "field", rover }, { kind: "uplink", gateway: "north" }]);
      return { rover, operator: pick(["east", "west"]), profile: { link, up: conditions(), down: conditions() },
        action: pick([{ command: "move-to", position: point() }, { command: "return-home" }]),
        outcome: pick(["fail", "finish"]), outage: kind === "endurance" || pick([false, true]),
        readings: Array.from({ length: pick([3, 6, 10]) }, point) };
    },
  };
}

async function round(field, fleet, operators, choice) {
  const { desk, act } = field;
  const { rover, operator, profile, action, outcome, outage, readings } = choice;
  const { link } = profile;
  const scout = fleet[rover], other = fleet[rover === "scout" ? "mule" : "scout"];
  const assetId = scout.id;
  const live = () => desk.asset(assetId);
  await act({ kind: "profile", profile });
  const input = { type: "command", requestId: crypto.randomUUID(), assetId, action };
  const reply = await operators[operator].request(input);
  same("Operator command accepted", reply.type, "accepted");
  const id = reply.taskId;
  await expect("Command reached only " + rover, () => scout.work?.tasks, [{ id, action }]);
  await scout.do("confirm");
  await expect("Queue confirmed", () => live().queue?.taskIds, [id]);
  await scout.do("start");
  await expect("Task running", () => desk.task(id)?.execution.state, "running");
  if (outage) await act({ kind: "cut", link });
  for (const position of readings) {
    await scout.do("position", position);
    await other.do("position", { ...position, longitude: position.longitude - 0.01 });
    await delay(100);
  }
  if (outage) await expect("Contact lost", () => live().contact.status, "no");
  await scout.do(outcome, "Wheel stuck");
  const fix = outcome === "finish" ? action.position ?? scout.home : readings.at(-1);
  same("Task ended at the expected Position", scout.state.position, fix);
  if (outage) {
    same("Failure or completion still local", desk.task(id).execution.state, "running");
    await act({ kind: "restore", link });
  }
  await act({ kind: "profile", profile: { link, up: clear, down: clear } });
  await scout.do("position", fix);
  const result = outcome === "fail" ? "failed" : "done";
  await expect("Recovered outcome", () => desk.task(id)?.execution.state, result);
  await expect("Queue drained", () => live().queue?.taskIds, []);
  await expect("Caught up", () => [live().contact.status, live().catchingUp], ["yes", false]);
  for (const client of Object.values(operators)) {
    await expect("Operator sees the recovered Task", () => client.task(id)?.execution, desk.task(id).execution);
    await expect("Operator sees latest Position", () => client.asset(assetId).reports.find(r => r.report === "position")?.position, fix);
  }
  same("Outcome in history", (await desk.workHistory(assetId)).filter(e => e.update?.taskId === id).at(-1)?.update,
    scout.state.latest.find(u => u.taskId === id));
  await field.checkpoint();
}

async function exercise(plan, next, until) {
  const proof = current.getStore();
  const field = await lab();
  const { desk, url } = field;
  const operators = { east: desk, west: await connect(url, { kind: "interface", name: "West", deviceId: "west" }) };
  field.observe("west", operators.west);
  const close = proof.close;
  proof.close = async () => { operators.west.close(); await close(); };
  await field.startGateway();
  const fleet = { scout: await field.asset("Scout"), mule: await field.asset("Mule") };
  for (const asset of Object.values(fleet)) await asset.do("position");
  for (let i = 0; ; i++) {
    if (next && i) {
      if (plan.kind !== "endurance" || performance.now() + 15000 >= until) break;
      plan.rounds.push(next());
      proof.save("plan.json", plan);
    }
    const choice = plan.rounds[i];
    if (!choice) break;
    proof.record("inputs", { i, choice });
    await round(field, fleet, operators, choice);
  }
}

export async function batch(kind, seconds, seed) {
  if (!Number.isFinite(seconds) || seconds < 15) throw Error("Allow at least 15 seconds for a complete scenario");
  const deadline = performance.now() + seconds * 1000;
  let count = 0, longest = 0;
  do {
    const started = performance.now();
    const { plan, next } = generate(kind, seed);
    plan.budgetMs = Math.round(deadline - started);
    plan.rounds.push(next());
    await attempt(plan, () => exercise(plan, next, deadline), deadline);
    count++;
    longest = Math.max(longest, performance.now() - started);
    if (kind === "endurance" || seed) break;
  } while (performance.now() + Math.max(15000, longest * 1.5) < deadline);
  console.log(count, "scenarios,", seconds, "second budget,", Math.round(deadline - performance.now()), "ms remaining");
}

export function replay(plan) {
  if (!["random", "endurance"].includes(plan.kind) || !plan.rounds.length) throw Error("Invalid recorded scenario");
  return attempt(plan, () => exercise(plan), plan.budgetMs && performance.now() + plan.budgetMs);
}

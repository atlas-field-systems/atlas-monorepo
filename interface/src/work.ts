import { useMemo } from "react";
import type { Reply } from "@atlas-field-systems/api";
import { TransportError, type Unsent } from "@atlas-field-systems/client";
import { desk, useAssetEvents, useTasks, type Asset, type Event, type Task } from "./core";
import { useUi } from "./ui";

export type TaskTiming = Pick<Task, "id" | "action"> & {
  acceptedAt: number; handedOffAt?: number; queuedAt?: number; startedAt?: number;
} & (
  | { end?: never; endedAt?: never; reason?: never }
  | { end: "done" | "failed" | "cancelled"; endedAt: number; reason?: string }
);

export const timeOf = (event: Event) => {
  if (event.type === "task") return Date.parse(event.update.eventTime);
  if (event.type === "queue") return Date.parse(event.queue.effectiveAt);
  if (event.type === "measured") return Date.parse(event.measurement.measuredAt);
  return Date.parse("receivedAt" in event ? event.receivedAt : event.decidedAt);
};

export function timingsOf(events: Event[], tasks: readonly Task[]) {
  const timings = new Map<string, TaskTiming>();
  for (const task of tasks) {
    const { id, action, execution } = task;
    const acceptedAt = Date.parse("attribution" in task ? task.attribution.createdAt : task.createdAt);
    const { state, eventTime } = execution;
    const timing = { id, action, acceptedAt };
    timings.set(id, state === "done" || state === "failed" || state === "cancelled"
      ? { ...timing, end: state, endedAt: Date.parse(eventTime), ...(execution.reason !== undefined && { reason: execution.reason }) }
      : timing);
  }
  function first(id: string, stage: "handedOffAt" | "queuedAt" | "startedAt", at: number) {
    const timing = timings.get(id);
    if (timing) timing[stage] = Math.min(timing[stage] ?? at, at);
  }
  for (const event of events) {
    if (event.type === "handedOff") first(event.taskId, "handedOffAt", timeOf(event));
    if (event.type === "queue") {
      const at = timeOf(event);
      for (const id of event.queue.taskIds) first(id, "queuedAt", at);
    }
    if (event.type === "task" && event.update.state === "running") first(event.update.taskId, "startedAt", timeOf(event));
  }
  return timings;
}

export function useTimings(assetId: string) {
  const events = useAssetEvents(assetId);
  const tasks = useTasks(assetId);
  return useMemo(() => timingsOf(events, tasks), [events, tasks]);
}

/** Stretches of time without contact. The last one can still be open. */
export function silences(events: Event[]) {
  const gaps: { from: number; to?: number }[] = [];
  for (const event of events) {
    if (event.type !== "contact") continue;
    const open = gaps.at(-1);
    if (event.status === "no") gaps.push({ from: timeOf(event) });
    else if (open && !open.to) open.to = timeOf(event);
  }
  return gaps;
}

/** Core's reply. Without one Core may still have done it, so this says what to check. */
export async function answered<T>(reply: Promise<T>, check: string): Promise<T | undefined> {
  try {
    return await reply;
  } catch (error) {
    if (!(error instanceof TransportError) || error.outcome !== "unknown") throw error;
    useUi.getState().tell({ tone: "warn", text: "Core did not answer", detail: check });
  }
}
export function submit(request: Unsent): Promise<Reply | undefined> {
  const id = "assetId" in request ? request.assetId : request.type === "cancel" ? desk.task(request.taskId)?.assetId : undefined;
  const asset = id && desk.asset(id);
  return answered(desk.send(request), request.type === "createFeature" ? `${request.feature.label} may already be shared. Check the list before sharing again.`
    : asset ? `Check ${asset.name}’s work before sending again.` : "Check the result before trying again.");
}
/** Sends one request and shows a refusal right away. */
export async function ask(request: Unsent): Promise<Extract<Reply, { type: "accepted" }> | undefined> {
  const reply = await submit(request);
  if (reply?.type !== "refused") return reply;
  useUi.getState().tell({ tone: "bad", text: "Core refused", detail: reply.reason });
}
export const unfinished = (task: Task) => ["pending", "queued", "running"].includes(task.execution.state);
export function isWaiting(id: string) {
  const state = desk.task(id)!.execution.state;
  return state === "pending" || state === "queued";
}

/** A drag changes only waiting places. A Task awaiting its outcome keeps its place. */
export function orderOf({ id, wantedQueue }: Asset): string[] {
  const { order } = useUi.getState();
  if (order?.assetId !== id) return wantedQueue;
  const waiting = wantedQueue.filter(isWaiting);
  const moved = [...order.ids.filter(id => waiting.includes(id)), ...waiting.filter(id => !order.ids.includes(id))];
  let next = 0;
  return wantedQueue.map(id => isWaiting(id) ? moved[next++]! : id);
}
export const tasksIn = (ids: string[]) => ids.flatMap(id => desk.task(id) ?? []);
export const confirmedQueue = (asset: Asset): string[] => asset.staleWork?.queues ? [] : asset.queue?.taskIds ?? [];

import { useMemo } from "react";
import { TransportError } from "@atlas-field-systems/client";
import { desk, useActivity, usePicture, type Asset, type Event, type Task } from "./core";
import { useUi } from "./ui";

type JobTiming = {
  id: string; action: Task["action"]; acceptedAt: number; handedOffAt?: number; queuedAt?: number; startedAt?: number;
};
export type Job = JobTiming & (
  | { end?: never; endedAt?: never; reason?: never }
  | { end: "done" | "failed" | "cancelled"; endedAt: number; reason?: string }
);

export function assetOf(event: Event): string | undefined {
  if ("assetId" in event && typeof event.assetId === "string") return event.assetId;
  if (event.type === "registered") return event.asset.id;
  if (event.type === "taskRequested") return event.task.assetId;
  if (event.source.startsWith("A")) return event.source;
}
export const timeOf = (event: Event) => {
  if (event.type === "task") return Date.parse(event.update.eventTime);
  if (event.type === "queue") return Date.parse(event.queue.effectiveAt);
  if (event.type === "measured") return Date.parse(event.measurement.measuredAt);
  return Date.parse("receivedAt" in event ? event.receivedAt : event.decidedAt);
};

export function jobsOf(events: Event[], assetId: string, tasks: Task[]) {
  const jobs = new Map<string, Job>();
  for (const task of tasks) {
    if (task.assetId !== assetId) continue;
    const { id, action, execution } = task;
    const acceptedAt = Date.parse("attribution" in task ? task.attribution.createdAt : task.createdAt);
    const { state, eventTime } = execution;
    const job = { id, action, acceptedAt };
    jobs.set(id, state === "done" || state === "failed" || state === "cancelled"
      ? { ...job, end: state, endedAt: Date.parse(eventTime), ...(execution.reason !== undefined && { reason: execution.reason }) }
      : job);
  }
  function first(id: string, stage: "handedOffAt" | "queuedAt" | "startedAt", at: number) {
    const job = jobs.get(id);
    if (job) job[stage] = Math.min(job[stage] ?? at, at);
  }
  for (const event of events) {
    if (assetOf(event) !== assetId) continue;
    if (event.type === "handedOff") first(event.taskId, "handedOffAt", timeOf(event));
    if (event.type === "queue") {
      const at = timeOf(event);
      for (const id of event.queue.taskIds) first(id, "queuedAt", at);
    }
    if (event.type === "task" && event.update.state === "running") first(event.update.taskId, "startedAt", timeOf(event));
  }
  return [...jobs.values()];
}

export function useJobs(assetId: string) {
  const { events } = useActivity();
  const tasks = usePicture(p => p.tasks);
  return useMemo(() => jobsOf(events, assetId, tasks), [events, assetId, tasks]);
}

/** Stretches of time without contact. The last one can still be open. */
export function silences(events: Event[], assetId: string) {
  const gaps: { from: number; to?: number }[] = [];
  for (const event of events) {
    if (event.type !== "contact" || event.source !== assetId) continue;
    const open = gaps.at(-1);
    if (event.status === "no") gaps.push({ from: timeOf(event) });
    else if (open && !open.to) open.to = timeOf(event);
  }
  return gaps;
}

type Unsent<R = Parameters<typeof desk.request>[0]> = R extends unknown ? Omit<R, "requestId"> : never;
export const send = (request: Unsent) => desk.request({ ...request, requestId: crypto.randomUUID() });
type Outcome = Awaited<ReturnType<typeof send>> | undefined;
export async function submit(request: Unsent): Promise<Outcome> {
  try {
    return await send(request);
  } catch (error) {
    if (!(error instanceof TransportError) || error.outcome !== "unknown") throw error;
    const id = "assetId" in request ? request.assetId : request.type === "cancel" ? desk.task(request.taskId)?.assetId : undefined;
    const asset = id && desk.asset(id);
    useUi.getState().tell({
      tone: "warn", text: "Core did not answer",
      detail: request.type === "createFeature" ? `${request.feature.label} may already be shared. Check the list before sharing again.`
        : asset ? `Check ${asset.name}’s work before sending again.` : "Check the result before trying again.",
    });
  }
}
/** Sends one request and shows a refusal right away. */
export async function ask(request: Unsent): Promise<Outcome> {
  const reply = await submit(request);
  if (reply?.type === "refused") useUi.getState().tell({ tone: "bad", text: "Core refused", detail: reply.reason });
  return reply;
}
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
export const confirmedQueue = (asset: Asset): string[] => asset.staleWork?.queues ? [] : asset.queue?.taskIds ?? [];

import { useMemo } from "react";
import { TransportError } from "@atlas-field-systems/client";
import { desk, useEvents, usePicture, type Asset, type Event, type Task } from "./core";
import { useUi } from "./ui";

export type Action = Task["action"];
export type Job = {
  id: string; action: Action; acceptedAt: number; handedOffAt?: number;
  queuedAt?: number; startedAt?: number; endedAt?: number; end?: "done" | "failed" | "cancelled"; reason?: string;
};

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
    const job: Job = { id, action, acceptedAt };
    const { state } = execution;
    if (state === "done" || state === "failed" || state === "cancelled") {
      job.end = state;
      job.endedAt = Date.parse(execution.eventTime);
      if (execution.reason !== undefined) job.reason = execution.reason;
    }
    jobs.set(id, job);
  }
  for (const event of events) {
    if (assetOf(event) !== assetId) continue;
    if (event.type === "handedOff") {
      // The Gateway records handoff before sending. Only Asset reports establish the next steps.
      const job = jobs.get(event.taskId);
      const at = timeOf(event);
      if (job) job.handedOffAt = Math.min(job.handedOffAt ?? at, at);
    } else if (event.type === "queue") {
      const at = timeOf(event);
      for (const id of event.queue.taskIds) {
        const job = jobs.get(id);
        if (job) job.queuedAt = Math.min(job.queuedAt ?? at, at);
      }
    } else if (event.type === "task" && event.update.state === "running") {
      const job = jobs.get(event.update.taskId);
      const at = timeOf(event);
      if (job) job.startedAt = Math.min(job.startedAt ?? at, at);
    }
  }
  return [...jobs.values()];
}

export function useJobs(assetId: string) {
  const events = useEvents();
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

type Request = Parameters<typeof desk.request>[0];
type Unsent = Request extends infer R ? R extends Request ? Omit<R, "requestId"> : never : never;
export const send = (request: Unsent) => desk.request({ ...request, requestId: crypto.randomUUID() } as Request);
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
  return wantedQueue.map(id => isWaiting(id) ? moved[next++] : id);
}
export const confirmedQueue = (asset: Asset): string[] => asset.staleWork?.queues ? [] : asset.queue?.taskIds ?? [];

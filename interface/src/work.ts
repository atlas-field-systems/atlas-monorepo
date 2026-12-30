// What one Asset was asked to do and what it reported back, rebuilt from the activity feed.
import { TransportError } from "@atlas-field-systems/client";
import { desk, type Asset, type Event } from "./core";
import { useUi } from "./ui";

export type Action = Extract<Event, { type: "taskRequested" }>["task"]["action"];
export type Job = {
  id: string; action: Action; sentAt: number; by: string;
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

export function jobsOf(events: Event[], assetId: string) {
  const jobs = new Map<string, Job>();
  function cancelled(id: string, at: number) {
    const job = jobs.get(id);
    if (job) { job.endedAt = at; job.end = "cancelled"; }
  }
  for (const event of events) {
    if (assetOf(event) !== assetId) continue;
    if (event.type === "taskRequested") {
      const { task } = event;
      jobs.set(task.id, { id: task.id, action: task.action, sentAt: timeOf(event), by: event.actor.name });
    } else if (event.type === "queue") {
      for (const id of event.queue.taskIds) {
        const job = jobs.get(id);
        if (job) job.queuedAt ??= Date.parse(event.queue.effectiveAt);
      }
    } else if (event.type === "task") {
      const job = jobs.get(event.update.taskId);
      if (!job) continue;
      if (event.update.state === "running") job.startedAt ??= timeOf(event);
      else {
        job.endedAt = timeOf(event);
        job.end = event.update.state;
        job.reason = event.update.reason;
      }
    } else if (event.type === "cancelRequested") {
      for (const { taskId, confirmedBy } of event.targets) if (confirmedBy) cancelled(taskId, timeOf(event));
    } else if (event.type === "confirmedUnsent") {
      cancelled(event.taskId, timeOf(event));
    }
  }
  return [...jobs.values()];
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
/** The order an Asset's Tasks show in. While someone moves one, that is the order they would get. A running Task stays first. */
export function orderOf({ id, wantedQueue, running }: Asset): string[] {
  const { order } = useUi.getState();
  if (order?.assetId !== id) return wantedQueue;
  const waiting = wantedQueue.filter(task => task !== running?.taskId);
  return [...running ? [running.taskId] : [], ...order.ids.filter(task => waiting.includes(task)), ...waiting.filter(task => !order.ids.includes(task))];
}
export const appliedPause = (asset: Asset) =>
  asset.reports.some(r => r.report === "setting" && r.setting === "pause" && r.value === true);

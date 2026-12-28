import type { Event } from "./core";
import { commandName } from "./format";

/** One plain line per event, or nothing for bookkeeping between systems. */
export function describe(event: Event, name: (id?: string) => string): { text: string; tone?: "bad" | "warn" } | undefined {
  const asset = "assetId" in event && typeof event.assetId === "string" ? name(event.assetId) : name(event.source);
  switch (event.type) {
    case "started": return { text: "Run started" };
    case "registered": return { text: event.asset.name + " registered" };
    case "taskRequested": return { text: `${commandName[event.task.action.command]} sent to ${name(event.task.assetId)} by ${event.actor.name}` };
    case "commandRefused": return { text: `${asset} command refused. ${event.reason}`, tone: "bad" };
    case "cancelRequested": return { text: `Cancel requested for ${asset} by ${event.actor.name}` };
    case "reordered": return { text: `${asset} queue reordered by ${event.actor.name}` };
    case "task": {
      const { state, reason } = event.update;
      if (state === "running") return { text: reason ? `${asset}. ${reason}` : asset + " started its Task" };
      if (state === "failed") return { text: `${asset} failed its Task. ${reason}`, tone: "bad" };
      return { text: asset + (state === "done" ? " finished its Task" : " cancelled its Task") };
    }
    case "contact": return event.status === "no" ? { text: asset + " lost contact", tone: "bad" } : { text: asset + " in contact" };
    case "settingRequested": return { text: `${event.setting.value ? "Pause" : "Resume"} sent to ${asset} by ${event.actor.name}` };
    case "measured": return event.measurement.report === "setting" ? { text: asset + (event.measurement.value ? " paused" : " resumed") } : undefined;
    case "connected": return { text: event.actor.name + " connected" };
    case "disconnected": return { text: event.session.name + " disconnected", tone: event.session.kind === "gateway" ? "bad" : undefined };
    case "health": return event.health === "healthy" ? undefined : { text: name(event.source) + " is " + event.health, tone: "warn" };
    case "featureCreated": return "actor" in event ? { text: `${event.feature.label} drawn by ${event.actor.name}` } : undefined;
    case "fileUploaded": return { text: event.object.name + " uploaded" };
  }
}

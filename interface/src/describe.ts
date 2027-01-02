import { assetOf, type Event } from "./core";

/** A setting's key as words. */
const words = (key: string) => key.replace(/[A-Z]/g, letter => " " + letter.toLowerCase());

/** One plain line per event, or nothing for bookkeeping between systems. An Asset's own history leaves its name out. */
export function describe(event: Event, name: (id?: string) => string, task: (id: string) => string): { text: string; tone?: "bad" | "warn" } | undefined {
  const asset = name(assetOf(event) ?? event.source);
  const who = (did: string) => asset ? asset + " " + did : did.charAt(0).toUpperCase() + did.slice(1);
  const to = asset && " to " + asset;
  switch (event.type) {
    case "started": return { text: "Run started" };
    case "registered": return { text: who("registered") };
    case "taskRequested": return { text: `${task(event.task.id)} requested${asset && " for " + asset} by ${event.actor.name}` };
    case "commandRefused": return { text: `${who("command refused")}. ${event.reason}`, tone: "bad" };
    case "cancelRequested": return { text: `Cancel sent${to} for ${event.targets.map(t => task(t.taskId)).join(", ")} by ${event.actor.name}` };
    case "confirmedUnsent": return { text: `${task(event.taskId)}${asset && " for " + asset} cancelled by ${event.actor.name}` };
    case "reordered": return { text: who("queue reordered by " + event.actor.name) };
    case "task": {
      const { taskId, state, reason } = event.update;
      const what = task(taskId);
      if (state === "running") return { text: reason ? (asset && asset + ". ") + reason : who("started " + what) };
      if (state === "failed") return { text: `${who("failed " + what)}. ${reason}`, tone: "bad" };
      return { text: who((state === "done" ? "finished " : "cancelled ") + what) };
    }
    case "contact": return event.status === "no" ? { text: who("lost contact"), tone: "bad" } : { text: who("in contact") };
    case "settingRequested": return { text: `${event.setting.value ? "Pause" : "Resume"} requested${asset && " for " + asset} by ${event.actor.name}` };
    case "measured": return { text: who(event.measurement.value ? "paused" : "resumed") };
    case "connected": return { text: event.actor.name + " connected" };
    case "disconnected": return { text: event.session.name + " disconnected" + (event.actor === "core" ? "" : " by " + event.actor.name), tone: event.session.kind === "gateway" ? "bad" : undefined };
    case "health": return event.health === "healthy" ? undefined : { text: name(event.source) + " is " + event.health, tone: "warn" };
    case "featureCreated": return { text: `${event.feature.label} drawn by ${event.actor.name}` };
    case "featureReplaced": return { text: `${event.feature.label} changed by ${event.actor.name}` };
    case "featureDeleted": return { text: `${name(event.feature.id)} deleted by ${event.actor.name}` };
    case "managementSummary": {
      const { gatewayId, operation, target, status, actor } = event;
      const what = (target === "fieldlink" ? "Fieldlink " : "") + (operation === "edit" ? "settings change" : "restart");
      const subject = name(gatewayId) + " " + what;
      if (status === "relayed") return { text: subject + " requested by " + actor.name };
      if (status === "succeeded") return { text: subject + " succeeded" };
      return { text: subject + " " + (status === "unknown" ? "outcome unknown" : status), tone: "bad" };
    }
    case "management": {
      const { action, outcome, actor } = event;
      const gateway = name(event.gatewayId);
      const what = action.type === "edit" ? `${words(action.setting)} ${action.value}` : action.target === "fieldlink" ? "Fieldlink restart" : "restart";
      if (outcome.status === "relayed") return { text: `${what.charAt(0).toUpperCase() + what.slice(1)} sent to ${gateway} by ${actor.name}` };
      if (outcome.status !== "succeeded") return { text: `${gateway} ${what} did not go through. ${outcome.reason}`, tone: "bad" };
      if (action.type === "edit") return { text: `${gateway} saved ${what}` };
      return { text: gateway + (action.target === "fieldlink" ? " restarted its Fieldlink" : " restarted") };
    }
    case "pluginControl": return { text: `${name(event.pluginId)} ${event.mayCommandAssets ? "may" : "may not"} command Assets, set by ${event.actor.name}` };
    case "areaSelected": return { text: "Offline area chosen by " + event.actor.name };
    case "providersSelected": return { text: "Map sources chosen by " + event.actor.name };
    case "fileUploaded": return { text: assetOf(event) ? who("uploaded " + event.object.name) : `${event.object.name} uploaded by ${event.actor.name}` };
    case "fileNoteReplaced": return { text: `Note on ${event.object.name} changed by ${event.actor.name}` };
    case "fileDeleted": return { text: `${name(event.object.id)} deleted by ${event.actor.name}` };
    case "availability": case "backlog": case "queue": case "handedOff":
    case "jobStarted": case "jobCancelRequested": case "jobReported": case "jobResultsReplaced":
      return undefined;
    default: event satisfies never;
  }
}

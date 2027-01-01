import { randomUUID } from "node:crypto";
import { type connect, TransportError } from "@atlas-field-systems/client";
import type { Management, ManagementResult } from "@atlas-field-systems/api";
import type { Fieldlink } from "@atlas-field-systems/gateway/sdk";
import type { Instance } from "./instance.js";

type Client = Awaited<ReturnType<typeof connect>>;

type Control = {
  persist(): void;
  restart(target: "gateway" | "fieldlink"): Promise<void>;
};

export function management(
  client: Client, type: string, link: Fieldlink, saved: Instance["remote"], pending: Instance["restart"], control: Control,
) {
  const interval = {
    description: "How often the Gateway sends diagnostics to Core",
    unit: "s", value: saved?.diagnosticInterval ?? 5, requiresRestart: false,
  };
  for (const [key, value] of Object.entries(saved?.fieldlink ?? {})) link.edit(key, value);
  let healthy = false;
  let timer: NodeJS.Timeout;

  async function send(request: Parameters<Client["request"]>[0]) {
    try {
      await client.request(request);
    } catch (error) {
      if (!(error instanceof TransportError)) throw error;
    }
  }

  async function publish() {
    if (client.status() !== "live") return;
    const details = {
      health: healthy ? "healthy" : "unhealthy",
      fieldlink: { type, diagnostics: link.diagnostics(), settings: link.settings },
      settings: { diagnosticInterval: interval },
    };
    await send({ type: "gatewayDetails", requestId: randomUUID(), details });
  }

  function schedule() {
    clearInterval(timer);
    timer = setInterval(publish, interval.value * 1000);
  }

  async function result(managementId: string, outcome: ManagementResult) {
    await send({ type: "managementResult", requestId: randomUUID(), managementId, outcome });
  }

  let waiting = pending ? [pending] : [];
  async function confirm() {
    if (!healthy || client.status() !== "live") return;
    for (const id of waiting.splice(0)) {
      await result(id, { status: "succeeded" });
      if (pending === id) {
        pending = undefined;
        control.persist();
      }
    }
  }

  async function apply({ managementId, action }: Management) {
    if (action.type === "restart") {
      healthy = false;
      await publish();
      await control.restart(action.target);
      if (action.target === "fieldlink") {
        waiting.push(managementId);
        await confirm();
      }
      return;
    }
    const { value, setting } = action;
    const previous = interval.value;
    const previousField = action.target === "fieldlink" ? link.settings[setting]!.value : undefined;
    try {
      if (action.target === "fieldlink") link.edit(setting, value);
      else {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 3600)
          throw Error("Use a whole number of seconds from 1 to 3600.");
        interval.value = value;
      }
    } catch (error) {
      return result(managementId, { status: "failed", reason: error instanceof Error ? error.message : String(error) });
    }
    try {
      control.persist();
    } catch {
      if (previousField !== undefined) link.edit(setting, previousField);
      else interval.value = previous;
      return result(managementId, { status: "failed", reason: "Could not save the setting on the Gateway." });
    }
    if (action.target === "gateway") schedule();
    await result(managementId, { status: "succeeded", value });
  }

  // Core can relay requests as soon as it sees the connection.
  const ready = Promise.withResolvers<void>();
  let serial = ready.promise;
  client.watchManagement(message => {
    const { action, managementId } = message;
    if (action.type === "restart" && action.target === "gateway") {
      if (pending) return; // One outcome closes all outstanding Gateway restarts.
      pending = managementId;
      control.persist();
    }
    const run = client.run;
    serial = serial.then(async () => {
      if (client.run !== run || client.status() !== "live") return;
      if (action.type === "restart" && action.target === "gateway") clearInterval(timer);
      await apply(message);
    });
  });

  schedule();
  return {
    started: ready.resolve,
    pending: () => pending,
    async online(newRun: boolean) {
      if (newRun) {
        pending = undefined;
        waiting = [];
      }
      await publish();
      await confirm();
    },
    async health(ready: boolean) {
      healthy = ready;
      await publish();
      await confirm();
    },
    values() {
      const fieldlink = Object.fromEntries(Object.entries(link.settings).map(([name, setting]) => [name, setting.value]));
      return { diagnosticInterval: interval.value, fieldlink };
    },
  };
}

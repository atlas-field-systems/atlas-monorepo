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
  client: Client, link: Fieldlink, saved: Instance["remote"], pending: Instance["restart"], control: Control,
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
      fieldlink: { type: link.type, diagnostics: link.diagnostics(), settings: link.settings },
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

  const restarts = pending ?? [];
  let waiting = [...restarts];
  async function confirm() {
    if (!healthy || client.status() !== "live") return;
    for (const id of waiting.splice(0)) {
      await result(id, { status: "succeeded" });
      if (restarts.includes(id)) {
        restarts.splice(restarts.indexOf(id), 1);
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
    const previous = action.target === "fieldlink" ? link.settings[setting].value : interval.value;
    try {
      if (action.target === "fieldlink") link.edit(setting, value);
      else {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 3600)
          throw Error("Use a whole number of seconds from 1 to 3600.");
        interval.value = value;
      }
    } catch (error) {
      return result(managementId, { status: "failed", reason: (error as Error).message });
    }
    try {
      control.persist();
    } catch {
      if (action.target === "fieldlink") link.edit(setting, previous);
      else interval.value = previous as number;
      return result(managementId, { status: "failed", reason: "Could not save the setting on the Gateway." });
    }
    if (action.target === "gateway") schedule();
    await result(managementId, { status: "succeeded", value });
  }

  // The first Gateway restart takes the connection down. Save every ID
  // received before that happens so the returning instance can answer them all.
  let serial = Promise.resolve();
  let stopping = false;
  client.watchManagement(message => {
    const { action, managementId } = message;
    if (action.type === "restart" && action.target === "gateway") {
      restarts.push(managementId);
      control.persist();
      if (stopping) return;
      stopping = true;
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
    pending: () => restarts.length ? restarts : undefined,
    async online(newRun: boolean) {
      if (newRun) {
        restarts.length = 0;
        waiting = [];
        stopping = false;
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

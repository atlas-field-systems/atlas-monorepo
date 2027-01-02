import { type Client, interrupted } from "./core.js";
import { reasonOf } from "./io.js";
import type { Management, ManagementResult } from "@atlas-field-systems/api";
import type { Fieldlink } from "@atlas-field-systems/gateway/sdk";
import type { Instance } from "./instance.js";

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

  async function publish() {
    if (client.status() !== "live") return;
    const details = {
      health: healthy ? "healthy" : "unhealthy",
      fieldlink: { type, diagnostics: link.diagnostics(), settings: link.settings },
      settings: { diagnosticInterval: interval },
    };
    await client.send({ type: "gatewayDetails", details }).catch(interrupted);
  }

  function schedule() {
    clearInterval(timer);
    timer = setInterval(publish, interval.value * 1000);
  }

  async function result(managementId: string, outcome: ManagementResult) {
    await client.send({ type: "managementResult", managementId, outcome }).catch(interrupted);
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
      return result(managementId, { status: "failed", reason: reasonOf(error) });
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
    const restart = action.type === "restart" && action.target === "gateway";
    if (restart) {
      if (pending) return; // One outcome closes all outstanding Gateway restarts.
      pending = managementId;
      control.persist();
    }
    const run = client.run;
    serial = serial.then(async () => {
      if (client.run !== run || client.status() !== "live") return;
      if (restart) clearInterval(timer);
      await apply(message);
    });
  });

  async function update() {
    await publish();
    await confirm();
  }

  schedule();
  return {
    started: ready.resolve,
    pending: () => pending,
    online(newRun: boolean) {
      if (newRun) {
        pending = undefined;
        waiting = [];
      }
      return update();
    },
    health(ready: boolean) {
      healthy = ready;
      return update();
    },
    values() {
      const fieldlink = Object.fromEntries(Object.entries(link.settings).map(([name, setting]) => [name, setting.value]));
      return { diagnosticInterval: interval.value, fieldlink };
    },
  };
}

import { setTimeout as delay } from "node:timers/promises";
import { connect, TransportError, VersionError } from "@atlas-field-systems/client";
import type { Instance } from "./instance.js";
import { log } from "./io.js";

export type Configuration = { core: string; name: string; fieldlink: string; key?: string };

export type Client = Awaited<ReturnType<typeof connect>>;

// The client reconnects. Refusals and invalid messages still belong to the caller.
export function interrupted(error: unknown): asserts error is TransportError {
  if (!(error instanceof TransportError)) throw error;
}

function mismatch(error: VersionError) {
  const update = error.update === "core" ? "Core" : "Gateway";
  return `Core API ${error.coreVersion}, Gateway API ${error.clientVersion}. Update ${update}.`;
}

export type Startup = (failure?: string) => Promise<void>;

export async function connectCore({ core, name, key }: Configuration, previous: Instance | undefined, startup: Startup) {
  const identity = key ? { key } : { gatewayId: previous?.gatewayId, previousRun: previous?.run };
  for (;;) {
    try {
      return await connect(core, { kind: "gateway", name, ...identity }, {
        onVersionMismatch(error) {
          log("error", { error: mismatch(error) });
        },
      });
    } catch (error) {
      if (error instanceof VersionError) throw Error(mismatch(error));
      interrupted(error);
      await startup(error.message);
      await delay(1000);
    }
  }
}

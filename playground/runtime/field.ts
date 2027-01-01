import { spawn } from "node:child_process";
import { mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Action, Measurement, Reply, RoverEvent, Setup, Frame, TraceItem } from "../model.ts";

export type Command = Exclude<Action, { kind: "load" }>;
export type Request = { run: string; id: number; action: Command };
export type Update =
  | RoverEvent
  | { people: string[] }
  | { patrol: Frame["patrol"] | null }
  | { core: Frame["core"]; run: string }
  | { measurements: Measurement[] }
  | { gateway: string; gatewayId: string }
  | { run: string; trace: TraceItem };
export type Message = Update | Reply | { ready: true };
export type Field = Awaited<ReturnType<typeof launch>>;

export async function launch(
  home: string,
  origin: string,
  setup: Setup,
  update: (event: Update) => void,
  fail: (error: Error) => void,
) {
  const data = mkdtempSync(join(home, "field-"));
  const parentNet = readlinkSync("/proc/self/ns/net");
  const guest = spawn(
    "unshare",
    [
      "--map-root-user",
      "--net",
      "--pid",
      "--fork",
      "--kill-child",
      "--mount-proc",
      "bash",
      "-ec",
      'ip link set lo up; exec "$@"',
      "bash",
      process.execPath,
      join(import.meta.dirname, "supervisor.ts"),
      home,
      data,
      origin,
      parentNet,
    ],
    {
      detached: true,
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      env: { ...process.env, ATLAS_HOME: data, TMPDIR: data, ATLAS_IP_INTERFACE: "127.0.0.1" },
    },
  );
  const ready = Promise.withResolvers<void>();
  let pending: PromiseWithResolvers<void> | undefined;
  let stopping = false;
  const closed = Promise.withResolvers<number | NodeJS.Signals | null>();
  function failed(error: Error) {
    if (stopping) return;
    ready.reject(error);
    pending?.reject(error);
    fail(error);
  }
  guest.once("error", failed);
  guest.once("close", (code, signal) => {
    closed.resolve(signal ?? code);
    failed(Error("Field stopped (" + (signal ?? code) + "). Check the Playground terminal."));
  });
  guest.on("message", (message: Message) => {
    if (stopping) return;
    if ("ready" in message) ready.resolve();
    else if ("id" in message) {
      if (message.error) pending!.reject(Error(message.error));
      else pending!.resolve();
      pending = undefined;
    } else update(message);
  });
  async function close() {
    stopping = true;
    // Keep the pipe open until the supervisor has stopped publishing measurements.
    const requested = guest.connected;
    if (requested) guest.send("stop");
    const status = await closed.promise;
    rmSync(data, { recursive: true, force: true });
    if (requested && status !== 0) throw Error("Field shutdown failed (" + status + ")");
  }
  guest.send(setup);
  try {
    await ready.promise;
  } catch (error) {
    await close();
    throw error;
  }
  return {
    data,
    close,
    act(request: Request) {
      pending = Promise.withResolvers<void>();
      guest.send(request);
      return pending.promise;
    },
  };
}

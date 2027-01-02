import { spawn } from "node:child_process";
import { mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Action, DeviceAction, Measurement, Reply, RoverEvent, Setup, Snapshot, GatewayReceipt } from "../model.ts";

export type Command = Exclude<Action, { kind: "load" }> | DeviceAction
  | { kind: "stopCore" | "startCore" }
  | { kind: "stopGateway" | "startGateway" | "detach" | "attach"; key: string }
  | { kind: "restart"; key: string };

export type Options = {
  screens: string[];
  initialAdmin?: { username: string; password: string };
  wire?: string;
  gatewayProbe?: string;
};
export type Log = { source: string; at: string; entry: unknown };
export type Request = { run: string; id: number; action: Command };
export type Update =
  | RoverEvent
  | { people: string[] }
  | { cuts: Snapshot["cuts"] }
  | { patrol: Snapshot["patrol"] | null }
  | { core: Snapshot["core"]; run: string }
  | { measurements: Measurement[] }
  | { gateway: string; gatewayId: string }
  | { run: string; trace: GatewayReceipt };
export type Message = { log: Log } | Update | Reply | { ready: true };
export type Field = Awaited<ReturnType<typeof launch>>;

export async function launch(
  home: string,
  origin: string,
  setup: Setup,
  update: (event: Update) => void,
  fail: (error: Error) => void,
  options?: Options,
  log?: (event: Log) => void,
) {
  const data = mkdtempSync(join(home, "field-"));
  const parentNet = readlinkSync("/proc/self/ns/net");
  const guest = spawn("unshare", [
    "--map-root-user", "--net", "--pid", "--fork", "--kill-child", "--mount-proc",
    "bash", "-ec", 'ip link set lo up; exec "$@"', "bash", process.execPath,
    join(import.meta.dirname, "supervisor.ts"), home, data, origin, parentNet,
  ], {
    detached: true, stdio: ["ignore", "inherit", options ? "pipe" : "inherit", "ipc"],
    env: { ...process.env, ATLAS_HOME: data, TMPDIR: data, ATLAS_IP_INTERFACE: "127.0.0.1" },
  });
  guest.stderr?.on("data", bytes => log?.({ source: "stderr", at: new Date().toISOString(), entry: String(bytes) }));
  const ready = Promise.withResolvers<void>();
  let pending: PromiseWithResolvers<void> | undefined;
  let stopping = false;
  let stopped: Error | undefined;
  const closed = new Promise<number | NodeJS.Signals | null>(resolve => {
    guest.once("exit", (code, signal) => resolve(signal ?? code));
  });
  guest.on("message", (message: Message) => {
    if (stopping) return;
    if ("log" in message) log?.(message.log);
    else if ("ready" in message) ready.resolve();
    else if ("id" in message) {
      if (message.error) pending!.reject(Error(message.error));
      else pending!.resolve();
      pending = undefined;
    } else update(message);
  });
  void closed.then(status => {
    if (stopping) return;
    const error = Error("Field stopped (" + status + ").");
    stopped = error;
    ready.reject(error);
    pending?.reject(error);
    fail(error);
  });
  async function close(timeoutMs?: number) {
    stopping = true;
    // Keep the pipe open until the supervisor has stopped publishing measurements.
    const requested = guest.connected;
    if (requested) guest.send("stop");
    // unshare --kill-child tears down the isolated PID namespace with its supervisor.
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => guest.kill("SIGKILL"), timeoutMs);
    const status = await closed;
    clearTimeout(timer);
    rmSync(data, { recursive: true, force: true });
    if (requested && status !== 0) throw Error("Field shutdown failed (" + status + ")");
  }
  guest.send({ setup, options });
  try {
    await ready.promise;
  } catch (error) {
    await close();
    throw error;
  }
  let serial = Promise.resolve();
  return {
    data,
    close,
    act(request: Request) {
      const result = serial.then(() => {
        if (stopped) throw stopped;
        pending = Promise.withResolvers<void>();
        guest.send(request);
        return pending.promise;
      });
      serial = result.catch(() => {});
      return result;
    },
  };
}

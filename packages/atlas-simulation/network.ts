import { execFileSync } from "node:child_process";
import { readlinkSync } from "node:fs";
import { clear, linkKey, type Conditions, type Link, type Measurement, type Profile } from "./model.ts";

type Counters = { bytes: number; drops: number };
type Direction = Counters & { id: string };
type Connection = {
  profile: Profile;
  up: Direction;
  down: Direction;
  sampledAt: number;
};

function tc(command: string) {
  return execFileSync("tc", command.split(" "), { encoding: "utf8" });
}

function shape(id: string, { delayMs, jitterMs, lossPercent, rateKbps }: Conditions) {
  // netem ignores jitter at exactly zero delay. Explicit zero rate clears an earlier cap.
  const delay = jitterMs && !delayMs ? "1us" : `${delayMs}ms`;
  tc(`qdisc replace dev lo parent ${id} netem delay ${delay} ${jitterMs}ms loss ${lossPercent}% rate ${rateKbps}kbit`);
}

export class Network {
  #links = new Map<string, Connection>();
  #cuts = new Map<string, Link>();
  get cuts() { return [...this.#cuts.values()]; }
  #rovers = new Map<string, { address: string; handle: number }>();

  constructor(parentNet: string) {
    if (!parentNet || readlinkSync("/proc/self/ns/net") === parentNet)
      throw Error("Playground requires a private network namespace");
    tc("qdisc add dev lo root handle 1: htb");
    tc("qdisc add dev lo clsact");
  }

  #add(link: Link, up: string, down: string) {
    const pref = link.kind === "field" ? 1 : 2;
    let next = this.#links.size * 2;
    function direction(match: string): Direction {
      const id = "1:" + (++next).toString(16);
      tc(`class add dev lo parent 1: classid ${id} htb rate 1tbit quantum 65536`);
      tc(`qdisc add dev lo parent ${id} netem`);
      tc(`filter add dev lo parent 1: protocol ip pref ${pref} flower ${match} classid ${id}`);
      return { id, bytes: 0, drops: 0 };
    }
    this.#links.set(linkKey(link), {
      profile: { link, up: clear, down: clear },
      up: direction(up),
      down: direction(down),
      sampledAt: performance.now(),
    });
  }

  gateway(key: string, relayPort: number) {
    this.#add({ kind: "uplink", gateway: key }, `ip_proto tcp dst_port ${relayPort}`, `ip_proto tcp src_port ${relayPort}`);
  }

  rover(key: string): string {
    const existing = this.#rovers.get(key);
    if (existing) return existing.address;
    const handle = this.#rovers.size + 2;
    const address = `127.0.${Math.floor(handle / 256)}.${handle % 256}`;
    execFileSync("ip", ["addr", "add", address + "/32", "dev", "lo"]);
    // Discovery replies must advertise the address that accepts the TLS connection.
    execFileSync("ip", ["route", "replace", "local", address + "/32", "dev", "lo", "src", "127.0.0.1", "table", "local"]);
    this.#add({ kind: "field", rover: key }, `src_ip ${address}`, `dst_ip ${address}`);
    this.#rovers.set(key, { address, handle });
    return address;
  }

  disconnect(key: string, blocked: boolean) {
    const { address, handle } = this.#rovers.get(key)!;
    const action = blocked ? "drop" : "pass";
    tc(`filter replace dev lo egress protocol ip pref 1 handle ${handle} flower src_ip ${address} ` +
      `ip_proto udp dst_port 42310 action ${action}`);
    // Loopback ingress sees discovery replies after they leave the delay queue.
    tc(`filter replace dev lo ingress protocol ip pref 1 handle ${handle} flower dst_ip ${address} action ${action}`);
    if (blocked) execFileSync("ss", ["-4tK", "state", "established", "src", address, "dst", "127.0.0.1"]);
  }

  #connection(link: Link) {
    const connection = this.#links.get(linkKey(link));
    if (!connection) throw Error("Unknown link");
    return connection;
  }

  profile(profile: Profile) {
    const connection = this.#connection(profile.link);
    if (!this.#cuts.has(linkKey(profile.link))) {
      shape(connection.up.id, profile.up);
      shape(connection.down.id, profile.down);
    }
    connection.profile = profile;
  }

  cut(link: Link, blocked: boolean) {
    const connection = this.#connection(link);
    this.#cuts.delete(linkKey(link));
    if (!blocked) return this.profile(connection.profile);
    this.#cuts.set(linkKey(link), link);
    // Replacing the queue also discards packets still waiting out a delay.
    for (const { id } of [connection.up, connection.down])
      tc(`qdisc replace dev lo parent ${id} pfifo limit 0`);
  }

  sample(): Measurement[] {
    // Class counters survive changes to the queue below them, including cuts.
    // iproute2 6.1 prints class stats as text even with -j.
    const counters = new Map<string, Counters>();
    const stats = /^class htb (\S+) .*\n\s*Sent (\d+) bytes .* \(dropped (\d+),/gm;
    for (const [, id, bytes, drops] of tc("-s class show dev lo").matchAll(stats))
      counters.set(id!, { bytes: Number(bytes), drops: Number(drops) });
    const now = performance.now();
    return Array.from(this.#links.values(), connection => {
      const intervalMs = Math.round(now - connection.sampledAt);
      connection.sampledAt = now;
      function read(direction: Direction) {
        const { bytes, drops } = counters.get(direction.id)!;
        const bytesPerSecond = Math.round((bytes - direction.bytes) * 1000 / intervalMs);
        const dropped = drops - direction.drops;
        direction.bytes = bytes;
        direction.drops = drops;
        return { bytesPerSecond, dropped };
      }
      return { link: connection.profile.link, intervalMs, up: read(connection.up), down: read(connection.down) };
    });
  }
}

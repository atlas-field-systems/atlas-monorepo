// One private directory acts as a cable between two programs on the same machine.
import { once } from "node:events";
import { existsSync, statSync, unlinkSync } from "node:fs";
import { connect as dial, createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { deserialize, serialize } from "node:v8";

export const type = "cable";
export const options = [{ name: "cable", label: "Private cable directory", path: true }];
const address = folder => join(folder, "scout.sock");
const id = "scout";

// Newline framing, with Node's binary encoding to preserve file bytes.
function channel(socket) {
  const lines = createInterface({ input: socket });
  socket.on("error", () => socket.destroy());
  lines.on("error", () => socket.destroy());
  socket.on("close", () => lines.close());
  async function* read() {
    try {
      for await (const line of lines) yield deserialize(Buffer.from(line, "base64"));
    } catch (error) {
      if (socket.errored !== error) throw error;
    }
  }
  return {
    messages: read(),
    send(value) {
      if (socket.writable) socket.write(serialize(value).toString("base64") + "\n");
    },
  };
}

async function serve({ messages, send }, gateway) {
  const { value } = await messages.next();
  if (!value) return;
  const assignment = await gateway.register(id, value.asset, value.previous);
  if (!assignment) return;
  await gateway.backlog(id, value.pending);
  send({ assignment });
  await gateway.contact(id, "yes");
  try {
    for await (const frame of messages) {
      if ("available" in frame) await gateway.availability(id, frame.available);
      else if ("pending" in frame) await gateway.backlog(id, frame.pending);
      else {
        await gateway.report(id, frame.report);
        send({ receipt: frame.sequence });
      }
    }
  } finally {
    await gateway.contact(id, "no");
  }
}

export default function cable({ cable }) {
  const path = address(cable);
  const interval = { description: "How often to check the cable", unit: "ms", value: 500, requiresRestart: false };
  let server, timer, peer, check;
  return {
    settings: { checkInterval: interval },
    edit(name, value) {
      if (name !== "checkInterval" || !Number.isInteger(value) || value < 100 || value > 5000)
        throw Error("Choose a check interval between 100 and 5000 ms.");
      interval.value = value;
      if (timer) {
        clearInterval(timer);
        timer = setInterval(check, value);
      }
    },
    diagnostics() {
      return { connected: { description: "Rover connected", value: !!peer } };
    },
    async start(gateway) {
      if (existsSync(path) && statSync(path).isSocket()) unlinkSync(path);
      server = createServer(socket => {
        const session = channel(socket);
        peer = { socket, send: session.send };
        peer.done = serve(session, gateway).finally(() => {
          socket.destroy();
          peer = undefined;
        });
      });
      server.listen(path);
      await once(server, "listening");
      let healthy;
      check = async () => {
        const present = existsSync(path);
        if (healthy === present) return;
        healthy = present;
        if (!present) this.reset();
        await gateway.health(present, present ? undefined : "Cable unplugged.");
      };
      timer = setInterval(check, interval.value);
      await check();
    },
    send(localId, work) { peer.send({ work }); },
    reset() { peer?.socket.destroy(); },
    async stop() {
      clearInterval(timer);
      server.close();
      this.reset();
      await peer?.done;
    },
  };
}

// Each measurement kind, setting, thread, queue and Task has its own latest value.
function newestFirst(pending) {
  const times = new Map();
  const latest = new Map();
  const older = [];
  for (const entry of pending) {
    const { measurement: m, update, queue, reportId } = entry[1];
    const key = m?.setting ?? m?.thread ?? m?.report ?? update?.taskId ?? (queue ? "queue" : reportId);
    const time = m?.measuredAt ?? m?.observedAt ?? update?.eventTime ?? queue?.effectiveAt;
    latest.set(entry[0], { entry, key, time });
    if (!times.has(key) || time > times.get(key)) times.set(key, time);
  }
  // Move only strictly older reports out of the first batch, in source order.
  for (const [sequence, { entry, key, time }] of latest) {
    if (time < times.get(key)) {
      older.push(entry);
      latest.delete(sequence);
    }
  }
  return [...latest.values()].map(x => x.entry).concat(older);
}

export async function connect(folder, asset, signal) {
  const pending = new Map();
  let sequence = 0;
  let highest = 0;
  let assignment, session, catchingUp;

  async function open() {
    while (true) {
      signal?.throwIfAborted();
      const socket = dial(address(folder));
      try {
        await once(socket, "connect");
      } catch {
        await sleep(100);
        continue;
      }
      const next = channel(socket);
      const buffered = pending.size > 0;
      next.send({ asset, previous: assignment, pending: buffered });
      const { value } = await next.messages.next();
      if (!value) continue;
      if (assignment?.run !== value.assignment.run) {
        pending.clear();
        highest = 0;
      }
      session = next;
      assignment = value.assignment;
      highest = Math.max(highest, assignment.lastThread);
      catchingUp = new Set(pending.keys());
      if (buffered !== !!pending.size) session.send({ pending: !!pending.size });
      for (const [sequence, report] of newestFirst(pending)) session.send({ sequence, report });
      return;
    }
  }

  await open();
  return {
    switched: false,
    get assignment() { return assignment; },
    nextThread() { return ++highest; },
    availability(available) {
      asset.availableCommands = available;
      session.send({ available });
    },
    report(report) {
      if (report.measurement?.thread) highest = Math.max(highest, report.measurement.thread);
      pending.set(++sequence, report);
      session.send({ sequence, report });
    },
    work: (async function* () {
      while (true) {
        for await (const frame of session.messages) {
          if (frame.work) yield frame.work;
          else {
            pending.delete(frame.receipt);
            if (catchingUp.delete(frame.receipt) && !catchingUp.size) session.send({ pending: false });
          }
        }
        if (signal?.aborted) return;
        await open();
      }
    })(),
  };
}

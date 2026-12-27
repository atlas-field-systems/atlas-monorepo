import { mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Observe the Node consumer at the network boundary without changing its messages.
export function capture(t, onHistoryToken) {
  function sanitized(data) {
    return JSON.parse(data, (field, value) => {
      if (field === "historyToken") onHistoryToken?.(value);
      return ["uploadToken", "historyToken", "key", "ticket", "password", "token"].includes(field)
        ? "[redacted]"
        : value;
    });
  }
  const connections = [];
  const Original = globalThis.WebSocket;
  globalThis.WebSocket = class extends Original {
    constructor(url) {
      super(url);
      this.frames = [];
      this.frames.closed = new Promise((resolve) => this.addEventListener("close", resolve));
      connections.push(this.frames);
      this.addEventListener("message", (event) =>
        this.frames.push({ fromCore: sanitized(event.data) }),
      );
    }
    send(data) {
      this.frames.push({ toCore: sanitized(data) });
      super.send(data);
    }
  };
  t.after(() => {
    globalThis.WebSocket = Original;
  });
  return connections;
}

export function save(dir, connections, trail, data, run) {
  mkdirSync(dir, { recursive: true });
  const write = (name, body) =>
    writeFileSync(join(dir, name + ".json"), JSON.stringify(body, null, 2) + "\n");
  connections.forEach((frames) => write(frames[1].fromCore.session.id, frames));
  write("trail", trail);
  copyFileSync(join(data, "diagnostics.log"), join(dir, "diagnostics.log"));
  const file = run + ".jsonl";
  copyFileSync(join(data, file), join(dir, file));
}

import { once } from "node:events";
import { connect, createServer } from "node:net";

// Pass the Gateway's TLS stream through unchanged. The desks still talk to Core directly.
export async function relay(t, url) {
  const host = "127.0.0.1";
  const sockets = new Set();
  let offline = false;
  let silence = false;
  let intercept;
  let interrupt;
  let current;
  let hold;
  const server = createServer(gateway => {
    if (offline) return gateway.destroy();
    if (hold) {
      sockets.add(gateway);
      hold.resolve(() => gateway.destroy());
      hold = undefined;
      return;
    }
    const core = connect({ host, port: Number(new URL(url).port) });
    current = gateway;
    sockets.add(gateway);
    sockets.add(core);
    let cut = false;
    interrupt = first => {
      cut = true;
      gateway.unpipe(core);
      (first === "Core" ? core : gateway).destroy();
    };
    gateway.pipe(core);
    core.on("data", data => {
      if (cut) return;
      if (silence) intercept?.resolve();
      else gateway.write(data);
    });
    for (const socket of [gateway, core]) {
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        if (cut) return;
        gateway.destroy();
        core.destroy();
      });
    }
  });
  server.listen(0, host);
  await once(server, "listening");
  const stop = () => {
    offline = true;
    for (const socket of sockets) socket.destroy();
  };
  t.after(() => { stop(); server.close(); });
  return {
    url: "https://" + host + ":" + server.address().port,
    stop,
    holdNextConnection() {
      hold = Promise.withResolvers();
      return hold.promise;
    },
    interrupt(first) { interrupt(first); },
    holdRequests() {
      const gateway = current.pause();
      return () => gateway.resume();
    },
    loseNextReply() {
      intercept = Promise.withResolvers();
      current.once("data", () => { silence = true; });
      return intercept.promise;
    },
    holdReplies() { silence = true; },
    resume() { offline = false; silence = false; },
  };
}

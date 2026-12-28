import { once } from "node:events";
import { connect, createServer } from "node:net";

// Pass the Gateway's TLS stream through unchanged. The desks still talk to Core directly.
export async function relay(t, url) {
  const host = "127.0.0.1";
  const sockets = new Set();
  let offline = false;
  let silence = false;
  let intercept;
  const server = createServer(gateway => {
    if (offline) return gateway.destroy();
    const core = connect({ host, port: Number(new URL(url).port) });
    sockets.add(gateway);
    gateway.pipe(core);
    core.on("data", data => {
      if (silence) intercept?.resolve();
      else gateway.write(data);
    });
    for (const socket of [gateway, core]) {
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        gateway.destroy();
        core.destroy();
        sockets.delete(gateway);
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
    loseNextReply() {
      intercept = Promise.withResolvers();
      for (const socket of sockets) socket.once("data", () => { silence = true; });
      return intercept.promise;
    },
    holdReplies() { silence = true; },
    resume() { offline = false; silence = false; },
  };
}

// Both ends speak real TLS over this pair of TCP sockets. Drop bytes without a FIN.
import { once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { connect, createServer } from "node:net";
import tls from "node:tls";

const host = "127.0.0.1";
const targets = [];
let current;
let cut;
const paused = new Set();
const relay = createServer(rover => {
  const gateway = connect(targets.shift());
  current = { rover, gateway };
  if (cut?.up) paused.add(rover.pause());
  for (const [from, to] of [[rover, gateway], [gateway, rover]]) {
    from.on("data", bytes => {
      if (from !== cut?.up && from !== cut?.down && to.writable) to.write(bytes);
    });
    from.on("error", () => from.destroy());
    from.on("close", () => {
      // Leave the old Gateway socket silent when Scout gives up first.
      if (to !== cut?.down) to.destroy();
    });
  }
});
relay.listen(0, host);
await once(relay, "listening");
const open = tls.connect;
tls.connect = options => {
  targets.push({ host: options.host, port: options.port });
  return open({ ...options, host, port: relay.address().port });
};
syncBuiltinESMExports();
process.stdin.on("data", data => {
  const event = data.toString();
  if (event === "up") cut = { up: current.rover };
  else if (event === "reset") current.rover.resetAndDestroy();
  else if (event === "down") cut = { down: current.gateway };
  else if (event === "restore") {
    cut = undefined;
    for (const socket of paused) socket.resume();
    paused.clear();
  } else return;
  console.log(JSON.stringify({ event }));
});

import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as secureServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join, extname } from "node:path";
import { connect } from "node:tls";
import type { Duplex } from "node:stream";

export const host = "127.0.0.1";
const content = new Map(
  Object.entries({
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".json": "application/json",
    ".html": "text/html",
  }),
);
export type MapFetch = (url: string) => Promise<Response>;

export async function bridge(mapFetch: MapFetch) {
  const home = mkdtempSync(join(tmpdir(), "atlas-play-"));
  const keyFile = join(home, "key");
  const ca = join(home, "cert");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:localhost",
      "-keyout",
      keyFile,
      "-out",
      ca,
    ],
    { stdio: "ignore" },
  );
  const cert = readFileSync(ca, "utf8");
  const maps = createServer(async (req, res) => {
    try {
      const reply = await mapFetch(decodeURIComponent(req.url!.slice(1)));
      const bytes = Buffer.from(await reply.arrayBuffer());
      res.writeHead(reply.status, {
        "content-type": reply.headers.get("content-type") ?? "application/octet-stream",
      });
      res.end(bytes);
    } catch {
      res.writeHead(502).end();
    }
  });
  maps.listen(join(home, "maps"));
  await once(maps, "listening");

  const dist = join(import.meta.dirname, "../../interface/dist");
  const page = readFileSync(join(dist, "index.html"));
  const clients = new Set<Duplex>();
  let socketPath: string;
  const server = secureServer({ cert, key: readFileSync(keyFile) }, (req, res) => {
    const path = new URL(req.url!, origin).pathname;
    if (path === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page);
    if (path.startsWith("/assets/")) {
      try {
        const asset = readFileSync(join(dist, path));
        return res
          .writeHead(200, { "content-type": content.get(extname(path)) ?? "application/octet-stream" })
          .end(asset);
      } catch {
        return res.writeHead(404).end();
      }
    }
    const upstream = request(
      { socketPath, servername: "localhost", ca: cert, method: req.method, path: req.url, headers: req.headers },
      (reply) => {
        res.writeHead(reply.statusCode!, reply.headers);
        reply.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  server.on("upgrade", (req, socket, head) => {
    const relay = connect({ path: socketPath, servername: "localhost", ca: cert }, () => {
      relay.write(
        [
          req.method + " " + req.url + " HTTP/1.1",
          ...Object.entries(req.headers).map(([k, v]) => k + ": " + v),
          "",
          "",
        ].join("\r\n"),
      );
      relay.write(head);
      socket.pipe(relay).pipe(socket);
    });
    clients.add(socket);
    socket.on("close", () => {
      clients.delete(socket);
      relay.destroy();
    });
    socket.on("error", () => relay.destroy());
    relay.on("error", () => socket.destroy()).on("close", () => socket.destroy());
  });
  server.listen(0, host);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected an Interface port");
  const origin = "https://" + host + ":" + address.port;
  return {
    home,
    origin,
    ca,
    use(data: string) {
      socketPath = join(data, "core.sock");
      for (const socket of clients) socket.destroy();
    },
    close() {
      for (const socket of clients) socket.destroy();
      for (const listener of [server, maps]) {
        listener.close();
        listener.closeAllConnections();
      }
      rmSync(home, { recursive: true, force: true });
    },
  };
}

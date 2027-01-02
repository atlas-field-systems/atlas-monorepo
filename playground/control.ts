import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, extname, join } from "node:path";
import { buildSync } from "esbuild";
import { ZodError } from "zod";
import { host, type MapFetch } from "@atlas-field-systems/simulation/field";
import { open } from "./session.ts";
import { request } from "./setup.ts";
import { twoRovers, type Frame, type Setup } from "./model.ts";

function bundle() {
  const web = join(import.meta.dirname, "web");
  const app = buildSync({
    bundle: true,
    write: false,
    format: "esm",
    outfile: "app.js",
    loader: { ".woff2": "file" },
    stdin: {
      contents:
        'import "./web/style.css"; import { mount } from "./web/app.ts"; import { attach } from "./client.ts"; mount(attach(location.origin,"Browser"));',
      resolveDir: import.meta.dirname,
    },
  });
  const files = new Map<string, { type: string; body: Uint8Array }>();
  files.set("/", { type: "text/html", body: readFileSync(join(web, "index.html")) });
  const types: Record<string, string> = { ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2" };
  for (const { path, contents } of app.outputFiles) {
    files.set("/" + basename(path), { type: types[extname(path)]!, body: contents });
  }
  return files;
}

export async function serve({
  setup = twoRovers,
  port = 0,
  mapFetch,
}: { setup?: Setup; port?: number; mapFetch?: MapFetch } = {}) {
  let files: ReturnType<typeof bundle> | undefined;
  const session = await open(setup, mapFetch);
  const server = createServer(async (req, res) => {
    if (req.headers.host !== address || (req.headers.origin && req.headers.origin !== url))
      return res.writeHead(403).end();
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET" && req.url === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      // Each frame is a full snapshot. Keep only the latest while this viewer catches up.
      let pending: Frame | undefined;
      function write(frame: Frame) {
        if (res.writableNeedDrain) pending = frame;
        else res.write("data: " + JSON.stringify(frame) + "\n\n");
      }
      res.on("drain", () => {
        if (pending) write(pending);
        pending = undefined;
      });
      const unsubscribe = session.subscribe(write);
      res.on("close", unsubscribe);
      return;
    }
    if (req.method === "POST" && req.url === "/actions") {
      if (req.headers["content-type"]?.split(";")[0] !== "application/json") return res.writeHead(415).end();
      try {
        let body = "";
        for await (const chunk of req.setEncoding("utf8")) body += chunk;
        const { run, action, actor } = request.parse(JSON.parse(body));
        const receipt = await session.act(actor, run, action);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(receipt));
      } catch (error) {
        res.writeHead(400).end(error instanceof ZodError ? error.issues[0]!.message : "Expected a JSON action");
      }
      return;
    }
    files ??= bundle();
    const file = files.get(req.url!);
    if (req.method === "GET" && file)
      return res.writeHead(200, { "content-type": file.type + "; charset=utf-8" }).end(file.body);
    res.writeHead(404).end();
  });
  try {
    server.listen(port, host);
    await once(server, "listening");
  } catch (error) {
    await session.close();
    throw error;
  }
  const bound = server.address();
  if (!bound || typeof bound === "string") throw Error("Expected an HTTP port");
  const address = host + ":" + bound.port;
  const url = "http://" + address;
  return {
    url,
    ca: session.ca,
    async close() {
      server.close();
      server.closeAllConnections();
      await session.close();
    },
  };
}

import { createServer } from "node:http";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, createReadStream, readFileSync, writeFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { build } from "esbuild";

// Serve a private, pull-only OCI repository from the local Node image and a test worker.
export async function registry(t, folder, env) {
  const file = (name) => join(folder, name);
  if (!existsSync(file("node.tar")))
    execFileSync("sh", ["-ec", "docker save node:26-slim > node.tar"], { cwd: folder, env });
  execFileSync("tar", ["xf", "node.tar"], { cwd: folder });
  const read = (name) => JSON.parse(readFileSync(file(name)));
  const [{ Config, Layers }] = read("manifest.json");
  const base = read(Config);
  const layers = Layers.map((name) => ({
    mediaType: "application/vnd.oci.image.layer.v1.tar+gzip",
    digest: "sha256:" + name.split("/").at(-1),
    size: statSync(file(name)).size,
  }));
  function blob(bytes, type) {
    const hash = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(file("blobs/sha256/" + hash), bytes);
    return {
      digest: "sha256:" + hash,
      size: bytes.length,
      mediaType: "application/vnd.oci.image." + type,
    };
  }
  await build({
    entryPoints: ["core/test/docker/worker.js"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: file("worker.mjs"),
  });
  const worker = blob(
    execFileSync("tar", ["cf", "-", "worker.mjs"], { cwd: folder, maxBuffer: 16000000 }),
    "layer.v1.tar",
  );
  layers.push(worker);
  const repo = "worker-" + randomUUID();
  let manifest;
  const ids = new Set();
  function release(version) {
    const settings = [
      { name: "name", kind: "text", label: "Display name", default: "Search" },
      { name: "limit", kind: "number", label: "Maximum", default: 5 },
      {
        name: "shape",
        kind: "choice",
        label: "Shape",
        choices: ["point", "outline"],
        default: "point",
      },
    ];
    const config = blob(
      Buffer.from(
        JSON.stringify({
          architecture: base.architecture,
          os: base.os,
          config: {
            ...base.config,
            Cmd: ["node", "/worker.mjs"],
            Labels: {
              fixture: repo,
              "org.atlas.api": String(version),
              "org.atlas.settings": JSON.stringify(settings),
            },
          },
          rootfs: { type: "layers", diff_ids: [...base.rootfs.diff_ids, worker.digest] },
        }),
      ),
      "config.v1+json",
    );
    manifest = blob(
      Buffer.from(
        JSON.stringify({
          schemaVersion: 2,
          mediaType: "application/vnd.oci.image.manifest.v1+json",
          config,
          layers,
        }),
      ),
      "manifest.v1+json",
    );
    ids.add(manifest.digest);
  }
  release(1);
  const server = createServer((req, res) => {
    if (req.url === "/v2/") return res.end("{}");
    const [, , , kind, id] = req.url.split("/");
    const entry =
      kind === "manifests" && [manifest.digest, "latest"].includes(id)
        ? manifest
        : [read("blobs/sha256/" + manifest.digest.slice(7)).config, ...layers].find(
            (x) => x.digest === id,
          );
    if (!entry) return res.writeHead(404).end();
    res.writeHead(200, {
      "Content-Type": entry.mediaType,
      "Content-Length": entry.size,
      "Docker-Content-Digest": entry.digest,
    });
    if (req.method === "HEAD") return res.end();
    createReadStream(file("blobs/sha256/" + entry.digest.slice(7))).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return { ids, image: "127.0.0.1:" + server.address().port + "/" + repo + ":latest", release };
}

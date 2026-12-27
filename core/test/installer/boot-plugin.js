import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { registry } from "../docker/registry.js";

let close;
const { image } = await registry({ after: (fn) => (close = fn) }, "/tmp", process.env);
try {
  const cli = (...args) =>
    promisify(execFile)("node", ["/cli/atlas-core.mjs", "plugin", ...args, "--json"]);
  const pull = cli("install", image);
  pull.child.stdin.end("Boot worker\n\n\n");
  const { id } = JSON.parse((await pull).stdout);
  await cli("enable", id);
} finally {
  close();
}

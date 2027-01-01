import { randomBytes, randomUUID } from "node:crypto";
import { open, rename, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { credential, fingerprint } from "./trust.js";

export async function createRoverFile(flags: { trust?: string; id?: string; out?: string; json?: boolean }) {
  const output = flags.json ? process.stderr : process.stdout;
  const input = createInterface({ input: process.stdin, output });
  const lines = input[Symbol.asyncIterator]();
  async function ask(label: string) {
    output.write(label + ": ");
    return (await lines.next()).value?.trim();
  }
  try {
    const trust = flags.trust ?? await ask("Gateway trust file");
    const localId = flags.id ?? await ask("Rover local ID");
    const file = flags.out ?? await ask("Output file");
    if (!trust || !localId || !file) throw Error("Expected a trust file, local ID and output file");
    const key = randomBytes(32).toString("hex");
    const record = JSON.stringify({ localId, key, fingerprint: fingerprint(localId, key) }) + "\n";
    await using registry = await open(trust, "a+", 0o600);
    await registry.chmod(0o600);
    await writeFile(file, record, { flag: "wx", mode: 0o600 });
    const entries = (await registry.readFile("utf8")).split("\n").filter(Boolean);
    const others = entries.filter(line => credential(line).localId !== localId);
    if (others.length === entries.length) {
      await registry.appendFile(record);
    } else {
      // Handshakes must see either the old trust file or the complete replacement.
      const next = trust + "." + randomUUID();
      await writeFile(next, [...others, record].join("\n"), { flag: "wx", mode: 0o600 });
      await rename(next, trust);
    }
    console.log(flags.json ? JSON.stringify({ created: true }) : "Rover file created.");
  } finally {
    input.close();
  }
}

import { randomBytes } from "node:crypto";
import { open, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";

export async function createRoverFile(flags: { trust?: string; id?: string; out?: string }) {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const lines = input[Symbol.asyncIterator]();
  async function ask(label: string) {
    process.stdout.write(label + ": ");
    return (await lines.next()).value?.trim();
  }
  try {
    const trust = flags.trust ?? await ask("Gateway trust file");
    const localId = flags.id ?? await ask("Rover local ID");
    const file = flags.out ?? await ask("Output file");
    if (!trust || !localId || !file) throw Error("Expected a trust file, local ID and output file");
    const key = randomBytes(32).toString("hex");
    const record = JSON.stringify({ localId, key }) + "\n";
    await using registry = await open(trust, "a", 0o600);
    await registry.chmod(0o600);
    await writeFile(file, record, { flag: "wx", mode: 0o600 });
    await registry.appendFile(record);
    console.log("Rover file created.");
  } finally {
    input.close();
  }
}

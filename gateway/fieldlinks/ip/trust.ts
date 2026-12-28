import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function fingerprint(localId: string, key: string) {
  return createHash("sha256").update(JSON.stringify([localId, key])).digest("hex");
}

export function credential(record: string) {
  let data;
  try {
    data = JSON.parse(record);
  } catch {
    throw Error("Damaged rover file");
  }
  const { localId, key } = data ?? {};
  if (typeof localId !== "string" || !localId || typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key))
    throw Error("Damaged rover file");
  const identity = fingerprint(localId, key);
  if (data.fingerprint !== undefined && data.fingerprint !== identity) throw Error("Damaged rover file");
  return { localId, identity, psk: Buffer.from(key, "hex") };
}

export function trustedRovers(file: string) {
  const records = readFileSync(file, "utf8").trim().split("\n").map(credential);
  return new Map(records.map(record => [record.identity, record]));
}

// Restrict the handshake to a suite that requires the rover's pre-shared key.
export const tls = {
  minVersion: "TLSv1.2",
  maxVersion: "TLSv1.2",
  ciphers: "ECDHE-PSK-CHACHA20-POLY1305",
} as const;

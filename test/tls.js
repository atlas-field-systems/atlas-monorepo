import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setDefaultCACertificates } from "node:tls";

export function localTls(data, network) {
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1" + (network ? ",IP:" + network : ""),
    "-keyout", "key", "-out", "cert",
  ], { cwd: data, stdio: "ignore" });
  const cert = readFileSync(join(data, "cert"), "utf8");
  setDefaultCACertificates([cert]);
  return { cert, key: readFileSync(join(data, "key")) };
}

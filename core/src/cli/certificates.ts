import { X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { hostname, networkInterfaces } from "node:os";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function openssl(...args: string[]) {
  execFileSync("openssl", args, { stdio: "pipe" });
}
const subjectKey = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];

export function createAuthority(home: string) {
  const ca = join(home, "ca.pem");
  const today = new Date();
  const expiry = new Date(today);
  expiry.setUTCFullYear(today.getUTCFullYear() + 10);
  const days = (expiry.getTime() - today.getTime()) / 86400000;
  openssl(
    "req",
    "-x509",
    ...subjectKey,
    "-days",
    String(days),
    "-subj",
    "/CN=Atlas local CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
    "-keyout",
    join(home, "ca.key"),
    "-out",
    ca,
  );
  return ca;
}

export function machineCertificate(
  config: { ca: string; container: string; address?: string; tls: string },
  force = false,
) {
  const { tls, ca, container, address } = config;
  mkdirSync(tls, { recursive: true, mode: 0o700 });
  const cert = join(tls, "machine.pem");
  const key = join(tls, "machine.key");
  const names = new Set([hostname(), "localhost", container]);
  const ips = new Set(
    Object.values(networkInterfaces()).flatMap((entries) => entries?.map((e) => e.address) ?? []),
  );
  if (address) ips.add(address);
  const current = existsSync(cert) && new X509Certificate(readFileSync(cert));
  if (
    !force &&
    current &&
    current.validToDate.getTime() > Date.now() + 30 * 86400000 &&
    current.subjectAltName?.split(", ").length === names.size + ips.size &&
    [...names].every((n) => current.checkHost(n)) &&
    [...ips].every((ip) => current.checkIP(ip))
  )
    return { cert, key };
  const san = [...Array.from(names, (n) => "DNS:" + n), ...Array.from(ips, (ip) => "IP:" + ip)];
  const extensions = join(tls, "extensions");
  const request = join(tls, "machine.csr");
  writeFileSync(
    extensions,
    "basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=" +
      san.join(",") +
      "\n",
  );
  openssl("req", "-new", ...subjectKey, "-subj", "/CN=localhost", "-keyout", key, "-out", request);
  openssl(
    "x509",
    "-req",
    "-in",
    request,
    "-CA",
    ca,
    "-CAkey",
    join(ca, "..", "ca.key"),
    "-days",
    "365",
    "-extfile",
    extensions,
    "-out",
    cert,
  );
  return { cert, key };
}

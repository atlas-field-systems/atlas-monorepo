import { createHash, randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isAccountList, isKeyList, isLogin, isRole, type Api } from "@atlas-field-systems/api";

const cost = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
function verifier(password: string) {
  const salt = randomBytes(16);
  return [salt, scryptSync(password, salt, 64, cost)] as const;
}

export function access(db: DatabaseSync, clock: () => Date, initial?: Api["Login"]) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts'").get()) {
    if (!isLogin(initial)) {
      db.close();
      throw Error("Supply an initial Admin for the first normal Run");
    }
    db.exec(`BEGIN;
      CREATE TABLE accounts(
        username TEXT PRIMARY KEY, role TEXT NOT NULL, salt BLOB NOT NULL, hash BLOB NOT NULL
      )`);
    db.prepare("INSERT INTO accounts VALUES (?, 'admin', ?, ?)").run(
      initial.username.toLowerCase(), ...verifier(initial.password),
    );
    db.exec("COMMIT");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS programKeys(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, createdAt TEXT NOT NULL,
    hash BLOB UNIQUE NOT NULL, run TEXT, registrationId TEXT UNIQUE
  )`);
  if (db.prepare("PRAGMA table_info(programKeys)").all().some(column => column.name === "gatewayId"))
    db.exec("ALTER TABLE programKeys RENAME COLUMN gatewayId TO registrationId");
  db.exec(`CREATE TABLE IF NOT EXISTS pluginGrants(
    keyId TEXT PRIMARY KEY REFERENCES programKeys(id) ON DELETE CASCADE
  )`);
  const digest = (key: string) => createHash("sha256").update(key).digest();
  const lookup = db.prepare("SELECT * FROM accounts WHERE username = ?");
  function credentials(username: string) {
    const row = lookup.get(username);
    if (!row) return;
    const { role, salt, hash } = row;
    if (isRole(role) && salt instanceof Uint8Array && hash instanceof Uint8Array) return { role, salt, hash };
  }
  const sessions = new Map<string, { username: string; role: Api["Role"]; id: string }>();
  const devices = new Map<string, string>();
  function revoke(authorization?: string) {
    const session = authorization && sessions.get(authorization);
    if (!session) return false;
    devices.delete(session.id);
    return sessions.delete(authorization);
  }
  const tickets = new Map<string, { authorization: string; expires: number }>();
  return {
    program(kind: Api["KeyConnect"]["kind"], key: string, run: string) {
      const row = db.prepare("SELECT id,run,registrationId FROM programKeys WHERE kind=? AND hash=?").get(kind, digest(key));
      if (!row || typeof row.id !== "string") return;
      const registrationId = row.run === run && typeof row.registrationId === "string" ? row.registrationId : undefined;
      return { id: row.id, registrationId };
    },
    mayCommandAssets(pluginId: string) {
      return !!db
        .prepare("SELECT 1 FROM pluginGrants JOIN programKeys ON keyId=id WHERE registrationId=?")
        .get(pluginId);
    },
    setPluginControl(pluginId: string, enabled: boolean) {
      db.prepare(
        enabled
          ? "INSERT OR IGNORE INTO pluginGrants SELECT id FROM programKeys WHERE registrationId=?"
          : "DELETE FROM pluginGrants WHERE keyId IN (SELECT id FROM programKeys WHERE registrationId=?)",
      ).run(pluginId);
    },
    hasRegistration(registrationId: string) {
      return !!db.prepare("SELECT 1 FROM programKeys WHERE registrationId=?").get(registrationId);
    },
    bind(keyId: string, run: string, registrationId: string) {
      db.prepare("UPDATE programKeys SET run=?,registrationId=? WHERE id=?").run(run, registrationId, keyId);
    },
    keys(input: Api["KeyRequest"], run: string, revoked: (id: string) => void): Api["Reply"] {
      const { requestId } = input;
      if (input.type === "listKeys") {
        const keys = db
          .prepare("SELECT id, kind, label, createdAt, iif(run=?, registrationId, NULL) AS programId FROM programKeys ORDER BY rowid")
          .all(run)
          .map(({ programId, ...key }) => ({ ...key, ...(programId !== null && { programId }) }));
        const reply = { type: "accepted", requestId, keys };
        if (!isKeyList(reply)) throw Error("Invalid key metadata");
        return reply;
      }
      if (input.type === "revokeKey") {
        const removed = db
          .prepare("DELETE FROM programKeys WHERE id=? RETURNING registrationId")
          .get(input.keyId);
        if (!removed)
          return { type: "refused", requestId, reason: "That key is no longer active." };
        if (typeof removed.registrationId === "string") revoked(removed.registrationId);
        return { type: "accepted", requestId };
      }
      const { kind, label } = input;
      const key = randomBytes(32).toString("base64url");
      const metadata = { id: randomUUID(), kind, label, createdAt: clock().toISOString() };
      db.prepare("INSERT INTO programKeys(id,kind,label,createdAt,hash) VALUES(?,?,?,?,?)").run(
        metadata.id, kind, label, metadata.createdAt, digest(key),
      );
      return { type: "accepted", requestId, key, metadata };
    },
    async login({ username, password }: Api["Login"]) {
      username = username.toLowerCase();
      const account = credentials(username);
      const hash = await new Promise<Buffer>((resolve, reject) =>
        scrypt(password, account?.salt ?? randomBytes(16), 64, cost, (error, key) =>
          error ? reject(error) : resolve(key),
        ),
      );
      if (!db.isOpen || !account || !timingSafeEqual(hash, account.hash)) return;
      const current = credentials(username);
      if (!current || !timingSafeEqual(hash, current.hash)) return;
      const token = randomUUID();
      const id = randomUUID();
      const authorization = "Bearer " + token;
      devices.set(id, authorization);
      sessions.set(authorization, { username, role: current.role, id });
      return { token };
    },
    accounts(requestId: string): Api["AccountList"] {
      const accounts = db.prepare("SELECT username, role FROM accounts ORDER BY username").all();
      const reply = { type: "accepted", requestId, accounts };
      if (!isAccountList(reply)) throw Error("Invalid account list");
      return reply;
    },
    change(actor: Pick<Api["InterfaceSession"], "username">, request: Api["AccountRequest"]) {
      const username =
        request.type === "changePassword" ? actor.username! : request.username.toLowerCase();
      const exists = lookup.get(username);
      if (request.type === "createAccount") {
        if (exists) return "That username is taken. Choose another.";
        db.prepare("INSERT INTO accounts VALUES (?, ?, ?, ?)").run(
          username,
          request.role,
          ...verifier(request.password),
        );
        return;
      }
      if (!exists) return "No account has that username.";
      switch (request.type) {
        case "deleteAccount":
          db.prepare("DELETE FROM accounts WHERE username=?").run(username);
          break;
        case "changeRole":
          db.prepare("UPDATE accounts SET role=? WHERE username=?").run(request.role, username);
          break;
        case "changePassword":
        case "resetPassword":
          db.prepare("UPDATE accounts SET salt=?, hash=? WHERE username=?").run(
            ...verifier(request.password),
            username,
          );
      }
      for (const [key, session] of sessions) if (session.username === username) revoke(key);
    },
    active: (id: string) => devices.has(id),
    logout: revoke,
    disconnect: (id: string) => revoke(devices.get(id)),
    authenticated: (authorization: string) => sessions.get(authorization),
    issue(authorization: string) {
      const ticket = randomUUID();
      const now = clock().getTime();
      for (const [key, value] of tickets) if (value.expires <= now) tickets.delete(key);
      tickets.set(ticket, { authorization, expires: now + 30000 });
      return { ticket };
    },
    consume(ticket: string) {
      const grant = tickets.get(ticket);
      tickets.delete(ticket);
      if (grant && grant.expires > clock().getTime()) return sessions.get(grant.authorization);
    },
  };
}

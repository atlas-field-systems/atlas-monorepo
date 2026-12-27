import { randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isLogin, type Api } from "@atlas-field-systems/api";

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
      initial.username.toLowerCase(),
      ...verifier(initial.password),
    );
    db.exec("COMMIT");
  }
  const lookup = db.prepare("SELECT * FROM accounts WHERE username = ?");
  type Account = { username: string; role: Api["Role"]; salt: Uint8Array; hash: Uint8Array };
  const sessions = new Map<string, { username: string; role: Api["Role"]; id: string }>();
  const activeIds = new Set<string>();
  function revoke(authorization: string) {
    const session = sessions.get(authorization);
    if (!session) return false;
    activeIds.delete(session.id);
    return sessions.delete(authorization);
  }
  const tickets = new Map<string, { authorization: string; expires: number }>();
  return {
    async login({ username, password }: Api["Login"]) {
      username = username.toLowerCase();
      const account = lookup.get(username) as Account | undefined;
      const hash = await new Promise<Buffer>((resolve, reject) =>
        scrypt(password, account?.salt ?? randomBytes(16), 64, cost, (error, key) =>
          error ? reject(error) : resolve(key),
        ),
      );
      if (!db.isOpen || !account || !timingSafeEqual(hash, account.hash)) return;
      const current = lookup.get(username) as Account | undefined;
      if (!current || !timingSafeEqual(hash, current.hash)) return;
      const token = randomUUID();
      const id = randomUUID();
      activeIds.add(id);
      sessions.set("Bearer " + token, { username, role: current.role, id });
      return { token };
    },
    change(actor: Api["InterfaceSession"], request: Api["AccountRequest"]) {
      const username =
        request.type === "changePassword" ? actor.username! : request.username.toLowerCase();
      const exists = lookup.get(username);
      if (request.type === "createAccount") {
        if (exists) return "Username already exists";
        db.prepare("INSERT INTO accounts VALUES (?, ?, ?, ?)").run(
          username,
          request.role,
          ...verifier(request.password),
        );
        return;
      }
      if (!exists) return "Unknown account";
      switch (request.type) {
        case "deleteAccount":
          db.prepare("DELETE FROM accounts WHERE username=?").run(username);
          break;
        case "changeRole":
          db.prepare("UPDATE accounts SET role=? WHERE username=?").run(request.role, username);
          break;
        default:
          db.prepare("UPDATE accounts SET salt=?, hash=? WHERE username=?").run(
            ...verifier(request.password),
            username,
          );
      }
      for (const [key, session] of sessions) if (session.username === username) revoke(key);
    },
    active: (id: string) => activeIds.has(id),
    logout: revoke,
    disconnect(id: string) {
      for (const [key, session] of sessions) if (session.id === id) return revoke(key);
      return false;
    },
    authenticated: (authorization: string) => sessions.has(authorization),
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

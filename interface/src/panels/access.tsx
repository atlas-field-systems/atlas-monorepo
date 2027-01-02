// Who can sign in, and the keys Gateways and Plugins connect with. Everyone has their own account here. Admins also manage the rest.
import { KeyRound, UserRound } from "lucide-react";
import { useEffect, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type SubmitEvent } from "react";
import { desk, hasRole, me, signOut, useLive, useMay, useNow } from "../core";
import { age } from "../format";
import { keys } from "../keys";
import { readAccess, roleName, useSystem, type ApiKey } from "../system";
import { useUi } from "../ui";
import { ask } from "../work";
import { Back, Facts, Head, Sure, Tab } from "./list";

const programs = { gateway: "Gateway", plugin: "Plugin" } as const;
const openList = () => useUi.getState().select({ type: "access", id: "access" });
const nameOf = ({ programId }: ApiKey) => programId && (desk.gateway(programId) ?? desk.plugin(programId))?.name;
const usedBy = (key: ApiKey) => key.programId ? "Used by " + nameOf(key) : "Not used this Run";
/** The devices someone is signed in on right now. */
function useSignedIn() {
  const devices = useSystem(s => s.devices);
  return (username: string) => devices.filter(d => d.username === username && d.contact.status === "yes")
    .map(d => d.id === me.id ? "This browser" : d.name).join(", ") || "Signed out";
}

function Choice<T extends string>({ label, options, value, disabled, pick }: { label: string; options: Record<T, string>; value: T; disabled?: boolean; pick: (value: T) => void }) {
  return (
    <div className="commands" role="group" aria-label={label}>
      {keys(options).map(option => <button type="button" key={option} disabled={disabled} aria-pressed={option === value} onClick={() => { if (option !== value) pick(option); }}>{options[option]}</button>)}
    </div>
  );
}
const Field = ({ label, ...input }: { label: string; name: string } & InputHTMLAttributes<HTMLInputElement>) =>
  <label>{label}<input required pattern=".*\S.*" autoComplete="off" spellCheck={false} {...input} /></label>;

/** What is typed stays until Core accepts it. */
function Form({ act, send, cancel, children }: { act: string; send: (typed: (name: string) => string) => Promise<void>; cancel: () => void; children: ReactNode }) {
  const live = useLive();
  const [sending, setSending] = useState(false);
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSending(true);
    try {
      await send(name => { const value = data.get(name); return typeof value === "string" ? value : ""; });
    } finally { setSending(false); }
  }
  function key(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    cancel();
  }
  return (
    <form className="entry" onSubmit={submit} onKeyDown={key}>
      {children}
      <div className="commands"><button type="button" onClick={cancel}>Cancel</button><button className="primary" disabled={!live || sending}>{act}</button></div>
    </form>
  );
}

function OwnPassword({ cancel }: { cancel: () => void }) {
  const [differ, setDiffer] = useState(false);
  return (
    <Form act="Change" cancel={cancel} send={async typed => {
      const password = typed("password");
      setDiffer(password !== typed("again"));
      if (password === typed("again") && await ask({ type: "changePassword", password })) location.reload();
    }}>
      <Field label="New password" name="password" type="password" autoComplete="new-password" autoFocus />
      <Field label="Again" name="again" type="password" autoComplete="new-password" />
      <p data-tone={differ ? "bad" : undefined}>{differ ? "The two passwords differ." : "You sign in again with the new one."}</p>
    </Form>
  );
}

export function Account() {
  const live = useLive();
  const [changing, setChanging] = useState(false);
  return (
    <section>
      <h3>Account</h3>
      <Facts rows={[["User", me.username], ["Role", roleName[me.role]]]} />
      {changing ? <OwnPassword cancel={() => setChanging(false)} /> : <div className="commands">
        <button disabled={!live} onClick={() => setChanging(true)}>Change password</button>
        <button disabled={!live} onClick={signOut}>Sign out</button>
        {hasRole("admin") && <button className="whole" onClick={openList}>People and keys</button>}
      </div>}
    </section>
  );
}

function NewPerson({ cancel }: { cancel: () => void }) {
  const [role, setRole] = useState<keyof typeof roleName>("operator");
  return (
    <Form act="Add" cancel={cancel} send={async typed => {
      const username = typed("username").toLowerCase();
      if (!await ask({ type: "createAccount", username, password: typed("password"), role })) return;
      await readAccess();
      cancel();
    }}>
      <Field label="Username" name="username" autoFocus />
      <Field label="Password" name="password" />
      <Choice label="Role" options={roleName} value={role} pick={setRole} />
    </Form>
  );
}

function NewKey({ cancel }: { cancel: () => void }) {
  const [kind, setKind] = useState<keyof typeof programs>("gateway");
  return (
    <Form act="Create" cancel={cancel} send={async typed => {
      const reply = await ask({ type: "createKey", kind, label: typed("label") });
      if (!reply || !("key" in reply)) return;
      useSystem.setState({ issued: reply });
      useUi.getState().select({ type: "key", id: reply.metadata.id });
      await readAccess();
    }}>
      <Field label="Label" name="label" autoFocus />
      <Choice label="For" options={programs} value={kind} pick={setKind} />
    </Form>
  );
}

export function Access() {
  const { accounts = [], apiKeys = [] } = useSystem();
  const signedIn = useSignedIn(), now = useNow(), may = useMay("admin");
  const [adding, setAdding] = useState<"person" | "key">();
  const stop = () => setAdding(undefined);
  return (
    <>
      <header className="panel-head"><Back /></header>
      <div className="scroll">
        <section>
          <h3>People</h3>
          {accounts.map(({ username, role }) => <Tab key={username} item={{ type: "person", id: username }} mark={<UserRound />} kind={roleName[role]} name={username} info={[{ text: signedIn(username) }]} />)}
          {adding === "person" ? <NewPerson cancel={stop} /> : <div className="commands"><button disabled={!may} onClick={() => setAdding("person")}>Add person</button></div>}
        </section>
        <section>
          <h3>API keys</h3>
          {apiKeys.map(key => <Tab key={key.id} item={{ type: "key", id: key.id }} mark={<KeyRound />} kind={programs[key.kind] + " key"} fresh={age(now - Date.parse(key.createdAt))} name={key.label} info={[{ text: usedBy(key) }]} />)}
          {adding === "key" ? <NewKey cancel={stop} /> : <div className="commands"><button disabled={!may} onClick={() => setAdding("key")}>New key</button></div>}
        </section>
      </div>
    </>
  );
}

/** Goes back to the list once someone deletes what is open. */
function useGone(gone: boolean, id: string) {
  useEffect(() => { if (gone && useUi.getState().selected?.id === id) openList(); }, [gone]);
}

export function PersonDetails({ id }: { id: string }) {
  const person = useSystem(s => s.accounts?.find(a => a.username === id));
  const signedIn = useSignedIn(), may = useMay("admin");
  const [doing, setDoing] = useState<"reset" | "delete">();
  const stop = () => setDoing(undefined);
  useGone(!person, id);
  if (!person) return null;
  const change = async (request: Parameters<typeof ask>[0]) => { if (await ask(request)) { await readAccess(); stop(); } };
  return (
    <>
      <Head item={{ type: "person", id }} mark={<UserRound />} name={id} state={signedIn(id)} kind={roleName[person.role]} />
      {id === me.username ? <p className="quiet-line">This is you. Another Admin can change your role or delete your account.</p>
        : doing === "delete" ? <Sure question={`Delete ${id}?`} note={`${id} is signed out everywhere. Work they did keeps their name.`} act={["Delete", () => void change({ type: "deleteAccount", username: id })]} cancel={stop} />
          : doing === "reset" ? <Form act="Reset" cancel={stop} send={typed => change({ type: "resetPassword", username: id, password: typed("password") })}>
            <Field label="New password" name="password" autoFocus />
            <p>{id} is signed out everywhere.</p>
          </Form>
            : <>
              <div className="commands">
                <button disabled={!may} onClick={() => setDoing("reset")}>Reset password</button>
                <button disabled={!may} onClick={() => setDoing("delete")}>Delete</button>
              </div>
              <section>
                <h3>Role</h3>
                <Choice label="Role" options={roleName} value={person.role} disabled={!may} pick={role => void change({ type: "changeRole", username: id, role })} />
                <p className="quiet-line">A new role signs {id} out everywhere.</p>
              </section>
            </>}
    </>
  );
}

const handOver = { gateway: "Paste it into the Gateway’s setup.", plugin: "Paste it into atlas-core when you install the Plugin." };
function Secret({ secret, kind }: { secret: string; kind: keyof typeof programs }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <p className="secret">{secret}</p>
      <div className="commands">
        <button onClick={openList}>Done</button>
        <button className="primary" onClick={async () => { await navigator.clipboard.writeText(secret); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <p className="quiet-line">{handOver[kind]} Atlas cannot show it again.</p>
    </>
  );
}

export function KeyDetails({ id }: { id: string }) {
  const issued = useSystem(s => s.issued?.metadata.id === id ? s.issued : undefined);
  const key = useSystem(s => s.apiKeys?.find(k => k.id === id)) ?? issued?.metadata;
  const shown = useUi(u => u.open && u.selected?.id === id);
  const may = useMay("admin"), now = useNow();
  const [asking, setAsking] = useState(false);
  useEffect(() => () => useSystem.setState({ issued: undefined }), [shown]); // Looking away is the end of it.
  useGone(!key, id);
  if (!key) return null;
  const { programId, kind, label, createdAt } = key, name = nameOf(key);
  const gateway = programId ? desk.gateway(programId) : undefined;
  const count = gateway?.assetIds.length ?? 0;
  const note = name && `${name} disconnects at once.` + (count ? ` Its ${count === 1 ? "Asset loses" : count + " Assets lose"} contact and can take no new Tasks.` : "");
  return (
    <>
      <Head item={{ type: "key", id }} mark={<KeyRound />} name={label} state={usedBy(key)} kind={programs[kind] + " key"} />
      {issued ? <Secret secret={issued.key} kind={kind} />
        : asking ? <Sure question={`Delete ${label}?`} note={note} act={["Delete", async () => { if (await ask({ type: "revokeKey", keyId: id })) await readAccess(); }]} cancel={() => setAsking(false)} />
          : <>
            <div className="commands"><button disabled={!may} onClick={() => setAsking(true)}>Delete</button></div>
            <Facts rows={[
              ["Created", age(now - Date.parse(createdAt)) + " ago"],
              ["Used by", programId && <button className="text-button" onClick={() => useUi.getState().select({ type: kind, id: programId })}>{name}</button>],
            ]} />
          </>}
    </>
  );
}

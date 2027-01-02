// Files everyone in the Run shares. The list in the sidebar, and the open one filling the rest of the Files screen.
import { FileImage, FileText, Paperclip, Sheet } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { desk, sourceName, useActivity, useAsset, useLive, useMay, useNow, usePicture, type StoredFile } from "../core";
import { age, clock } from "../format";
import { useUi } from "../ui";
import { answered, ask } from "../work";
import { Confirm, PanelHead, Tab, useSearch } from "./list";

const marks = { image: <FileImage />, table: <Sheet />, text: <FileText />, other: <Paperclip /> };
const images: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };
const texts = ["txt", "log", "md", "json", "jsonl", "geojson", "yaml", "yml", "xml"];
const extension = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
/** Core keeps no type, so the name decides how a file shows. */
function kindOf(name: string): keyof typeof marks {
  const end = extension(name);
  return end in images ? "image" : end === "csv" ? "table" : texts.includes(end) ? "text" : "other";
}

/** Who sent a file. An open Run credits the device's ID, and only Activity knows its name. */
function useSender() {
  const { events } = useActivity();
  return useMemo(() => {
    const people = new Map<string, string>();
    for (const event of events)
      if (event.type === "fileUploaded" && event.actor.kind === "interface") people.set(event.object.id, event.actor.username ?? event.actor.name);
    return ({ id, attribution }: StoredFile) => people.get(id) ?? sourceName(attribution.createdBy);
  }, [events]);
}
const sentAt = (file: StoredFile) => Date.parse(file.attribution.createdAt);

export function FileTab({ file, sender }: { file: StoredFile; sender: string }) {
  const now = useNow();
  return <Tab item={{ type: "file", id: file.id }} mark={marks[kindOf(file.name)]} kind={"File " + file.id} fresh={age(now - sentAt(file))} name={file.name}
    info={[{ text: sender }, { text: file.note }]} />;
}

export function useFiles() {
  const files = usePicture(p => p.files), sender = useSender();
  return files.toSorted((a, b) => sentAt(b) - sentAt(a)).map(file => ({ file, sender: sender(file) }));
}

export function Files() {
  const files = useFiles();
  const search = useSearch();
  const may = useMay("operator");
  const picker = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  async function upload(chosen: File[]) {
    setSending(true);
    try {
      for (const file of chosen) {
        const reply = await answered(desk.upload({ requestId: crypto.randomUUID(), name: file.name }, await file.bytes()),
          `${file.name} may already be there. Check the list before uploading it again.`);
        if (reply?.type === "refused") useUi.getState().tell({ tone: "bad", text: "Core refused", detail: reply.reason });
        else if (reply && useUi.getState().screen === "files") useUi.getState().select({ type: "file", id: reply.objectId });
      }
    } finally { setSending(false); }
  }
  return (
    <>
      <PanelHead name="Files" search={search}>
        <div className="commands tools">
          <button disabled={!may || sending} onClick={() => picker.current!.click()}>{sending ? "Uploading" : "Upload"}</button>
          <input type="file" multiple hidden ref={picker} onChange={({ target }) => { void upload([...target.files!]); target.value = ""; }} />
        </div>
      </PanelHead>
      <div className="scroll">
        {files.filter(({ file, sender }) => search.matches(file.name, file.note, file.id, sender)).map(({ file, sender }) => <FileTab key={file.id} file={file} sender={sender} />)}
      </div>
    </>
  );
}

const most = 1000;
/** The cells of a CSV file, up to the most rows a page draws at once. */
function rowsOf(text: string) {
  const rows: string[][] = [[]];
  for (const [, quoted, plain = "", end] of text.matchAll(/(?:"([^"]*(?:""[^"]*)*)"|([^,\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1)!.push(quoted?.replaceAll('""', '"') ?? plain);
    if (end !== "," && rows.push([]) > most + 2) break; // One more than shows, to tell whether any are left out.
  }
  return rows.filter(row => row.join("") !== "");
}
const Cut = ({ cut }: { cut: boolean }) => cut && <p className="note">First {most.toLocaleString("en")} lines. Download it for the rest.</p>;

function Table({ text }: { text: string }) {
  const [head = [], ...rows] = useMemo(() => rowsOf(text), [text]);
  return (
    <>
      <table className="sheet">
        <thead><tr>{head.map((cell, i) => <th key={i}>{cell}</th>)}</tr></thead>
        <tbody>{rows.slice(0, most).map((row, y) => <tr key={y}>{row.map((cell, x) => <td key={x}>{cell}</td>)}</tr>)}</tbody>
      </table>
      <Cut cut={rows.length > most} />
    </>
  );
}
function Lines({ text }: { text: string }) {
  const lines = useMemo(() => text.split("\n", most + 1), [text]);
  return <><pre>{lines.slice(0, most).join("\n")}</pre><Cut cut={lines.length > most} /></>;
}
function Picture({ file, bytes }: { file: StoredFile; bytes: Uint8Array<ArrayBuffer> }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([bytes], { type: images[extension(file.name)] }));
    setUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes]);
  return url && <img src={url} alt={file.name} />;
}

/** What is in a file. Its content never changes, so one reading is enough. */
function Contents({ file }: { file: StoredFile }) {
  const kind = kindOf(file.name), live = useLive();
  const [bytes, setBytes] = useState<Uint8Array<ArrayBuffer> | "failed">();
  useEffect(() => {
    if (kind === "other" || !live || bytes instanceof Uint8Array) return;
    let current = true;
    void desk.download(file.id).then(read => read.slice(), () => "failed" as const).then(next => { if (current) setBytes(next); });
    return () => { current = false; };
  }, [live]);
  const text = useMemo(() => bytes instanceof Uint8Array && kind !== "image" ? new TextDecoder().decode(bytes) : "", [bytes, kind]);
  if (kind === "other") return <p className="quiet-line">Download it to open it.</p>;
  if (bytes === "failed") return <p className="quiet-line" data-tone="bad">Core did not send this file.</p>;
  if (!bytes) return <p className="quiet-line">Reading</p>;
  return kind === "image" ? <Picture file={file} bytes={bytes} /> : kind === "table" ? <Table text={text} /> : <Lines text={text} />;
}

async function save({ id, name }: StoredFile) {
  const url = URL.createObjectURL(new Blob([(await desk.download(id)).slice()]));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}

function OpenFile({ file }: { file: StoredFile }) {
  const live = useLive(), may = useMay("operator");
  const sender = useSender()(file), asset = useAsset(file.attribution.createdBy);
  const [asking, setAsking] = useState(false), [note, setNote] = useState<string>();
  const stop = () => setNote(undefined);
  async function keep() {
    const text = note?.trim();
    if (await ask({ type: "replaceFileNote", objectId: file.id, ...(text && { note: text }) })) stop();
  }
  function key(event: KeyboardEvent) {
    if (event.key === "Enter" && may) void keep();
    if (event.key !== "Escape") return;
    event.stopPropagation();
    stop();
  }
  const by: ReactNode = asset ? <button className="text-button" onClick={() => useUi.getState().select({ type: "asset", id: asset.id })}>{sender}</button> : sender;
  return (
    <>
      <div className="detail-head">
        {marks[kindOf(file.name)]}
        <div><h2>{file.name}</h2><p><span>{by} at {clock(sentAt(file))}</span><span>File {file.id}</span></p></div>
      </div>
      {note === undefined ? file.note && <p className="file-note">{file.note}</p>
        : <p className="file-note"><input className="note-input" aria-label="Note" autoFocus value={note} placeholder="Add a note" onChange={e => setNote(e.target.value)} onKeyDown={key} /></p>}
      {asking ? (
        <Confirm label="Delete" question={`Delete ${file.name} for everyone?`} cancel={() => setAsking(false)}>
          <button className="primary" disabled={!may} onClick={() => { setAsking(false); void ask({ type: "deleteFile", objectId: file.id }); }}>Delete</button>
        </Confirm>
      ) : note !== undefined ? (
        <div className="commands"><button className="primary" disabled={!may} onClick={keep}>Save</button><button onClick={stop}>Cancel</button></div>
      ) : (
        <div className="commands">
          <button disabled={!live} onClick={() => save(file)}>Download</button>
          <button disabled={!may} onClick={() => setNote(file.note ?? "")}>{file.note ? "Edit note" : "Add note"}</button>
          <button disabled={!may} onClick={() => setAsking(true)}>Delete</button>
        </div>
      )}
      <div className="contents"><Contents file={file} /></div>
    </>
  );
}

/** Covers the map while the Files screen is open. */
export function FileView() {
  const id = useUi(u => u.selected?.type === "file" ? u.selected.id : undefined);
  const file = usePicture(p => p.files.find(f => f.id === id));
  const any = usePicture(p => p.files.length > 0);
  return <section className="file-view" aria-label="Open file">{file ? <OpenFile key={file.id} file={file} /> : <p className="quiet-line">{any ? "Choose a file" : "No files yet"}</p>}</section>;
}

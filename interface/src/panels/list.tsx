// The parts every menu shares. A title with a search bar, and tabs that say something about each thing.
import { ChevronLeft, Search } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { symbolUrl } from "../map/symbols";
import { useMay } from "../core";
import { shared } from "../moves";
import { menuNames, menuOn, useUi, type Selected } from "../ui";

/** Focus Cancel first, and keep Escape from closing the selection underneath. */
export function Confirm({ label, question, cancel, children }: {
  label: string; question: ReactNode; cancel: () => void; children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current!.focus(), []);
  return (
    <div className="commands" role="alertdialog" aria-label={label}
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); cancel(); } }}>
      <p>{question}</p>
      <button ref={button} onClick={cancel}>Cancel</button>
      {children}
    </div>
  );
}

/** Asks before something that cannot be taken back, in the place of the button that was pressed. */
export function Sure({ question, note, act, cancel }: { question: string; note?: string; act: [string, () => void]; cancel: () => void }) {
  const may = useMay("admin");
  return (
    <Confirm label={question} question={question} cancel={cancel}>
      <button className="primary" disabled={!may} onClick={() => { cancel(); act[1](); }}>{act[0]}</button>
      {note && <p className="note">{note}</p>}
    </Confirm>
  );
}

export function useSearch() {
  const [text, setText] = useState("");
  const wanted = text.trim().toLowerCase();
  return { text, setText, matches: (...words: (string | undefined)[]) => words.join(" ").toLowerCase().includes(wanted) };
}

export function PanelHead({ name, search, children }: { name: string; search: ReturnType<typeof useSearch>; children?: ReactNode }) {
  return (
    <>
      <header className="panel-head"><h2 {...shared("title", name)}>{name}</h2></header>
      <label className="search">
        <Search />
        <input type="search" aria-label={"Search " + name} placeholder="Search" value={search.text} onChange={e => search.setText(e.target.value)} />
      </label>
      {children}
    </>
  );
}

/** `part` names it, so it can slide to where the next screen shows it. */
export type Info = { text?: string; tone?: "bad" | "warn"; part?: string };
export const partOf = ({ type, id }: Selected, part?: string) => part ? shared(type, id, part) : {};
export const Mark = ({ item, sidc }: { item: Selected; sidc: string }) => <img {...partOf(item, "mark")} src={symbolUrl(sidc)} alt="" />;

/** People chose these names, so they show exactly as typed. */
const cap = ({ type }: Selected) => type === "file" || type === "person" || type === "key" ? undefined : "cap";

/** One thing in a menu. What it is and how fresh it is, its name, then what it is doing. */
export function Tab({ item, mark, kind, fresh, name, info, end, onNear }: {
  onNear?: () => void; item: Selected; mark: ReactNode; kind: string; fresh?: string; name: string; info: (Info | undefined | false)[]; end?: Info;
}) {
  const selected = useUi(u => u.selected?.type === item.type && u.selected.id === item.id);
  return (
    <button className="tab" {...partOf(item, "box")} aria-pressed={selected} onPointerEnter={onNear} onClick={() => useUi.getState().select(item)}>
      <span className="tab-top">{mark}<span {...partOf(item, "kind")}>{kind}</span><span className="end" {...partOf(item, "age")}>{fresh}</span></span>
      <b className={cap(item)} {...partOf(item, "name")}>{name}</b>
      <span className="tab-info">
        {info.map(part => part && part.text && <span key={part.text} data-tone={part.tone} {...partOf(item, part.part)}>{part.text}</span>)}
        {end?.text && <span className="end" data-tone={end.tone} {...partOf(item, end.part)}>{end.text}</span>}
      </span>
    </button>
  );
}

/** `of` names what the rows are about, so they can slide when the page changes around them. */
export function Facts({ rows, of }: { rows: [string, ReactNode][]; of?: string }) {
  const part = (...name: string[]) => of ? shared(of, ...name) : {};
  return (
    <table className="readings"><tbody>
      {rows.filter(([, value]) => Boolean(value)).map(([key, value]) => <tr key={key}><th scope="row" {...part(key, "label")}>{key}</th><td colSpan={2} {...part(key)}>{value}</td></tr>)}
    </tbody></table>
  );
}

/** Slides back to the menu. */
export function Back() {
  const menu = useUi(menuOn);
  return <button className="back" onClick={() => useUi.setState({ open: false, ...(menu !== "system" && menu !== "files" && { panel: menu }) })}><ChevronLeft />{menu && menuNames[menu]}</button>;
}

export function Head({ item, mark, name, state, kind, tools }: { item: Selected; mark: ReactNode; name: ReactNode; state: ReactNode; kind: string; tools?: ReactNode }) {
  return (
    <>
      <header className="panel-head">
        {item.type === "person" || item.type === "key"
          ? <button className="back" onClick={() => useUi.getState().select({ type: "access", id: "access" })}><ChevronLeft />People and keys</button> : <Back />}
        {tools}
      </header>
      <div className="detail-head">
        {mark}
        <div>
          {typeof name === "string" ? <h2 className={cap(item)} {...partOf(item, "name")}>{name}</h2> : name}
          <p>{typeof state === "string" ? <span>{state}</span> : state}<span {...partOf(item, "kind")}>{kind}</span></p>
        </div>
      </div>
    </>
  );
}

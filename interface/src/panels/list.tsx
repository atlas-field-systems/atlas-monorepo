// The parts every menu shares. A title with a search bar, and tabs that say something about each thing.
import { ChevronLeft, Search } from "lucide-react";
import { useState, type ReactNode } from "react";
import { menuNames, menuOn, useUi, type Selected } from "../ui";

export function useSearch() {
  const [text, setText] = useState("");
  const wanted = text.trim().toLowerCase();
  return { text, setText, matches: (...words: (string | undefined)[]) => words.join(" ").toLowerCase().includes(wanted) };
}

export function PanelHead({ name, search, children }: { name: string; search: ReturnType<typeof useSearch>; children?: ReactNode }) {
  return (
    <>
      <header className="panel-head"><h2>{name}</h2></header>
      <label className="search">
        <Search />
        <input type="search" aria-label={"Search " + name} placeholder="Search" value={search.text} onChange={e => search.setText(e.target.value)} />
      </label>
      {children}
    </>
  );
}

type Info = { text?: string; tone?: "bad" | "warn" };
/** One thing in a menu. What it is and how fresh it is, its name, then what it is doing. */
export function Tab({ item, mark, kind, fresh, name, info, end, onNear }: {
  onNear?: () => void; item: Selected; mark: ReactNode; kind: string; fresh?: string; name: string; info: (Info | undefined | false)[]; end?: Info;
}) {
  const selected = useUi(u => u.selected?.type === item.type && u.selected.id === item.id);
  return (
    <button className="tab" aria-pressed={selected} onPointerEnter={onNear} onClick={() => useUi.getState().select(item)}>
      <span className="tab-top">{mark}<span>{kind}</span><span className="end">{fresh}</span></span>
      <b className="cap">{name}</b>
      <span className="tab-info">
        {info.map(part => part && part.text && <span key={part.text} data-tone={part.tone}>{part.text}</span>)}
        {end?.text && <span className="end" data-tone={end.tone}>{end.text}</span>}
      </span>
    </button>
  );
}

export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <table className="readings"><tbody>
      {rows.filter(([, value]) => value).map(([key, value]) => <tr key={key}><th scope="row">{key}</th><td colSpan={2}>{value}</td></tr>)}
    </tbody></table>
  );
}

export function Head({ mark, name, state, kind, tools }: { mark: ReactNode; name: string; state: ReactNode; kind: string; tools?: ReactNode }) {
  const menu = useUi(menuOn);
  return (
    <>
      <header className="panel-head">
        <button className="back" onClick={() => useUi.setState({ open: false, ...(menu !== "system" && { panel: menu }) })}><ChevronLeft />{menu && menuNames[menu]}</button>
        {tools}
      </header>
      <div className="detail-head">
        {mark}
        <div>
          <h2 className="cap">{name}</h2>
          <p>{typeof state === "string" ? <span>{state}</span> : state}<span>{kind}</span></p>
        </div>
      </div>
    </>
  );
}

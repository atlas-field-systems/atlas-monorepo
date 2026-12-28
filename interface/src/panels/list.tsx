// The parts every menu shares. A title with a search bar, and tabs that say something about each thing.
import { Search } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useUi, type Selected } from "../ui";

export function useSearch() {
  const [text, setText] = useState("");
  const wanted = text.trim().toLowerCase();
  return { text, setText, matches: (...words: (string | undefined)[]) => words.join(" ").toLowerCase().includes(wanted) };
}

export function PanelHead({ name, search }: { name: string; search: ReturnType<typeof useSearch> }) {
  return (
    <>
      <header className="panel-head"><h2>{name}</h2></header>
      <label className="search">
        <Search />
        <input type="search" aria-label={"Search " + name} placeholder="Search" value={search.text} onChange={e => search.setText(e.target.value)} />
      </label>
    </>
  );
}

type Info = { text?: string; tone?: "bad" | "warn" };
/** One thing in a menu. What it is and how fresh it is, its name, then what it is doing. */
export function Tab({ item, mark, kind, fresh, name, info, end, onDoubleClick }: {
  item: Selected; mark: ReactNode; kind: string; fresh?: string; name: string; info: (Info | undefined | false)[]; end?: Info; onDoubleClick?: () => void;
}) {
  const selected = useUi(u => u.selected?.type === item.type && u.selected.id === item.id);
  return (
    <button className="tab" aria-pressed={selected} onClick={() => useUi.getState().select(item, true)} onDoubleClick={onDoubleClick}>
      <span className="tab-top">{mark}<span>{kind}</span><span className="end">{fresh}</span></span>
      <b className="cap">{name}</b>
      <span className="tab-info">
        {info.map(part => part && part.text && <span key={part.text} data-tone={part.tone}>{part.text}</span>)}
        {end?.text && <span className="end" data-tone={end.tone}>{end.text}</span>}
      </span>
    </button>
  );
}

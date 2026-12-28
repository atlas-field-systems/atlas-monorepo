import { useMemo, useState } from "react";
import { useEvents, usePicture } from "../core";
import { describe } from "../describe";
import { clock } from "../format";
import { useUi } from "../ui";
import { assetOf, timeOf } from "../work";

export function useNames() {
  const assets = usePicture(p => p.assets), gateways = usePicture(p => p.gateways);
  return useMemo(() => {
    const names = new Map([...assets, ...gateways].map(r => [r.id as string, r.name]));
    return (id?: string) => names.get(id ?? "") ?? id ?? "";
  }, [assets, gateways]);
}

export function Activity() {
  const events = useEvents();
  const names = useNames();
  const [filter, setFilter] = useState("");
  const wanted = filter.trim().toLowerCase();
  const lines = useMemo(() => events
    .map((event, index) => ({ event, index, line: describe(event, names) }))
    .filter(({ line }) => line?.text.toLowerCase().includes(wanted))
    .reverse().slice(0, 400), [events, names, wanted]);
  function open(event: typeof events[number]) {
    const id = assetOf(event);
    if (!id) return;
    useUi.getState().select({ type: "asset", id });
    useUi.setState({ at: timeOf(event) });
  }
  return (
    <>
      <header className="panel-head">
        <h2>Activity</h2>
        <input type="search" aria-label="Filter activity" placeholder="Filter" value={filter} onChange={e => setFilter(e.target.value)} />
      </header>
      <div className="scroll">
        {lines.map(({ event, index, line }) => (
          <button className="row event-row" key={index} onClick={() => open(event)}>
            <time>{clock(timeOf(event))}</time>
            <span data-tone={line!.tone}>{line!.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}

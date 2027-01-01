import { useLayoutEffect, useMemo } from "react";
import { useActivity, usePicture } from "../core";
import { describe } from "../describe";
import { clock, stretch } from "../format";
import { restructure, shared } from "../moves";
import { taskName } from "../state";
import { useUi } from "../ui";
import { assetOf, timeOf } from "../work";
import { PanelHead, useSearch } from "./list";

export function useNames() {
  const assets = usePicture(p => p.assets), gateways = usePicture(p => p.gateways), plugins = usePicture(p => p.plugins);
  const { events } = useActivity();
  return useMemo(() => {
    const names = new Map([...assets, ...gateways, ...plugins].map(r => [r.id, r.name]));
    for (const e of events) if (e.type === "featureCreated" || e.type === "featureReplaced") names.set(e.feature.id, e.feature.label); // A deleted one has no name left.
    return (id?: string) => names.get(id ?? "") ?? id ?? "";
  }, [assets, gateways, plugins, events]);
}

/** Names a Task the same way everywhere, by its Command and number. */
export function useTaskNames() {
  const { events } = useActivity();
  return useMemo(() => {
    const names = new Map(events.flatMap(e => e.type === "taskRequested" ? [[e.task.id, taskName(e.task.action) + " " + e.task.id]] : []));
    return (id: string) => names.get(id) ?? id;
  }, [events]);
}

export function Activity() {
  const { events } = useActivity();
  const names = useNames();
  const taskOf = useTaskNames();
  const search = useSearch();
  const missed = useUi(u => u.missed);
  useLayoutEffect(() => { if (missed) search.setText(""); }, [missed]);
  const lines = useMemo(() => (missed?.events ?? events)
    .map((event, index) => ({ event, index, time: timeOf(event), line: event.type === "started" && (missed || index) ? { text: "Core restarted" } : describe(event, names, taskOf) }))
    .filter(({ line }) => line && search.matches(line.text))
    .sort((a, b) => a.time - b.time).reverse().slice(0, missed ? undefined : 400), [events, names, taskOf, missed, search.text]);
  function open(event: typeof events[number]) {
    if (event.type === "featureCreated" || event.type === "featureReplaced") return useUi.getState().select({ type: "feature", id: event.feature.id }, false);
    const id = assetOf(event);
    if (!id) return;
    useUi.getState().select({ type: "asset", id }, false);
    useUi.setState({ at: timeOf(event) });
  }
  return (
    <>
      <PanelHead name="Activity" search={search}>
        {missed && <div className="stretch-head">
          <b {...shared("missed", missed.from)}>{missed.events.length} missed</b>
          {missed.failed && <b data-tone="bad" {...shared("missed", missed.from, "failed")}>{missed.failed} failed</b>}<span>{stretch(missed)}</span>
          <button className="text-button end" onClick={() => restructure(() => useUi.setState({ missed: undefined }))}>Show all</button>
        </div>}
      </PanelHead>
      <div className="scroll">
        {lines.map(({ event, index, time, line }) => (
          <button className="row event-row" key={index} {...shared("event", time, line!.text)} onClick={() => open(event)}>
            <time>{clock(time)}</time>
            <span data-tone={line!.tone}>{line!.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}

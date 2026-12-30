import { useMemo } from "react";
import { useEvents, usePicture } from "../core";
import { describe } from "../describe";
import { clock, stretch } from "../format";
import { missedIn } from "../missed";
import { restructure, shared } from "../moves";
import { taskName } from "../state";
import { useUi } from "../ui";
import { assetOf, timeOf } from "../work";
import { PanelHead, useSearch } from "./list";

export function useNames() {
  const assets = usePicture(p => p.assets), gateways = usePicture(p => p.gateways), plugins = usePicture(p => p.plugins);
  const events = useEvents();
  return useMemo(() => {
    const names = new Map([...assets, ...gateways, ...plugins].map(r => [r.id as string, r.name]));
    for (const e of events) if (e.type === "featureCreated" || e.type === "featureReplaced") names.set(e.feature.id, e.feature.label); // A deleted one has no name left.
    return (id?: string) => names.get(id ?? "") ?? id ?? "";
  }, [assets, gateways, plugins, events]);
}

/** Names a Task the same way everywhere, by its Command and number. */
export function useTaskNames() {
  const events = useEvents();
  return useMemo(() => {
    const names = new Map(events.flatMap(e => e.type === "taskRequested" ? [[e.task.id as string, taskName(e.task.action) + " " + e.task.id]] : []));
    return (id: string) => names.get(id) ?? id;
  }, [events]);
}

export function Activity() {
  const events = useEvents();
  const names = useNames();
  const taskOf = useTaskNames();
  const search = useSearch();
  const missed = useUi(u => u.missed);
  const only = useMemo(() => missed && new Set(missedIn(events, missed)), [events, missed]);
  const lines = useMemo(() => events
    .map((event, index) => ({ event, index, time: timeOf(event), line: event.type === "started" && index ? { text: "Core restarted" } : describe(event, names, taskOf) }))
    .filter(({ event, line }) => line && (!only || only.has(event)) && search.matches(line.text))
    .sort((a, b) => a.time - b.time).reverse().slice(0, only ? undefined : 400), [events, names, taskOf, only, search.text]);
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
          <b {...shared("missed", missed.after)}>{only!.size} missed</b>
          {missed.failed && <b data-tone="bad" {...shared("missed", missed.after, "failed")}>{missed.failed} failed</b>}<span>{stretch(missed)}</span>
          <button className="text-button end" onClick={() => restructure(() => useUi.setState({ missed: undefined }))}>Show all</button>
        </div>}
      </PanelHead>
      <div className="scroll">
        {lines.map(({ event, index, time, line }) => (
          <button className="row event-row" key={index} {...shared("event", index)} onClick={() => open(event)}>
            <time>{clock(time)}</time>
            <span data-tone={line!.tone}>{line!.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}

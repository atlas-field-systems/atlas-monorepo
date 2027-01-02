import { useLayoutEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { assetOf, desk, useActivity, usePicture, type Event } from "../core";
import { describe } from "../describe";
import { clock, stretch, taskName } from "../format";
import { restructure, shared } from "../moves";
import { useUi } from "../ui";
import { timeOf } from "../work";
import { PanelHead, useSearch } from "./list";

// A deleted drawing or file has no name in the live picture.
export function useNames() {
  const { events } = useActivity();
  const current = usePicture(useShallow(({ assets, gateways, plugins }) =>
    new Map([...assets, ...gateways, ...plugins].map(record => [record.id, record.name]))));
  return useMemo(() => {
    const names = new Map(current);
    for (const e of events) {
      if (e.type === "featureCreated" || e.type === "featureReplaced") names.set(e.feature.id, e.feature.label);
      if (e.type === "fileUploaded") names.set(e.object.id, e.object.name);
    }
    return (id = "") => names.get(id) ?? id;
  }, [current, events]);
}

function taskOf(id: string) {
  const task = desk.task(id);
  return task ? taskName(task) : id;
}

export function linesOf(events: Event[], names: (id?: string) => string, feed?: "run" | "missed") {
  return events.flatMap((event, index) => {
    const restart = feed && event.type === "started" && (feed === "missed" || index > 0);
    const line = restart ? { text: "Core restarted" } : describe(event, names, taskOf);
    return line ? [{ event, index, time: timeOf(event), line }] : [];
  }).sort((a, b) => b.time - a.time || b.index - a.index);
}

export function Activity() {
  const { events } = useActivity();
  const names = useNames();
  const search = useSearch();
  const missed = useUi(u => u.missed);
  useLayoutEffect(() => { if (missed) search.setText(""); }, [missed]);
  const lines = useMemo(() => linesOf(missed?.events ?? events, names, missed ? "missed" : "run")
    .filter(({ line }) => search.matches(line.text))
    .slice(0, missed ? undefined : 400), [events, names, missed, search.text]);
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
          {missed.failures && <b data-tone="bad" {...shared("missed", missed.from, "failed")}>{missed.failures.length} failed</b>}<span>{stretch(missed)}</span>
          <button className="text-button end" onClick={() => restructure(() => useUi.setState({ missed: undefined }))}>Show all</button>
        </div>}
      </PanelHead>
      <div className="scroll">
        {lines.map(({ event, index, time, line }) => (
          <button className="row event-row" key={index} {...shared("event", time, line.text)} onClick={() => open(event)}>
            <time>{clock(time)}</time>
            <span data-tone={line.tone}>{line.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}

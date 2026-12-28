// The Observations on show. The latest of each, or the last ones inside the stretch of time the operator picked.
import { create } from "zustand";
import { desk, usePicture, type Sighting } from "./core";
import { idOf, timeOf } from "./sightings";
import { useUi } from "./ui";

export const useSeen = create<Sighting[]>(() => usePicture.getState().sightings);
/** Every report of an Observation, oldest first. Loaded from Core when opened, then extended by live reports. */
export const useReports = create<Record<string, Sighting[]>>(() => ({}));

const opened = new Set<string>();
export function openReports(sighting: Sighting) {
  const id = idOf(sighting);
  if (opened.has(id)) return;
  opened.add(id);
  const { sourceId, thread } = sighting.measurement;
  desk.sightings(sourceId, thread).then(reports => {
    useReports.setState({ [id]: reports });
    extend();
  }, () => opened.delete(id));
}
function extend() {
  const all = useReports.getState();
  const longer = usePicture.getState().sightings.flatMap(latest => {
    const reports = all[idOf(latest)];
    return reports && timeOf(latest) > timeOf(reports.at(-1)!) ? [[idOf(latest), [...reports, latest]]] : [];
  });
  if (longer.length) useReports.setState(Object.fromEntries(longer));
}

function show() {
  const { from = -Infinity, to = Infinity } = useUi.getState().seen;
  const next = usePicture.getState().sightings.flatMap(latest => {
    if (timeOf(latest) <= to) return timeOf(latest) >= from ? [latest] : [];
    openReports(latest);
    const last = useReports.getState()[idOf(latest)]?.findLast(sighting => timeOf(sighting) <= to);
    return last && timeOf(last) >= from ? [last] : [];
  });
  const old = useSeen.getState();
  if (next.length !== old.length || next.some((sighting, i) => sighting !== old[i])) useSeen.setState(next, true);
}
usePicture.subscribe((now, old) => {
  if (now.run !== old.run) {
    opened.clear();
    useReports.setState({}, true);
  }
  if (now.status === "live" && old.status !== "live") {
    const again = now.sightings.filter(sighting => opened.has(idOf(sighting)));
    opened.clear();
    again.forEach(openReports);
  }
  if (now.sightings !== old.sightings) { extend(); show(); }
});
useReports.subscribe(show);
useUi.subscribe((now, old) => { if (now.seen !== old.seen) show(); });

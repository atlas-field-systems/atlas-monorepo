// The Observations on show. The latest of each, or the last ones inside the stretch of time the operator picked.
import { create } from "zustand";
import { desk, usePicture, type Sighting } from "./core";
import { idOf, timeOf } from "./sightings";
import { useUi } from "./ui";

export const useSeen = create<Sighting[]>(() => usePicture.getState().sightings);
/** Every report of an Observation, oldest first. Loaded from Core when opened, then extended by live reports. */
export const useReports = create<Record<string, Sighting[]>>(() => ({}));

/** Terrain can change the outline without changing the time of the sighting. */
function include(reports: Sighting[], sighting: Sighting) {
  const time = timeOf(sighting);
  const at = reports.findLastIndex(r => timeOf(r) <= time);
  if (at >= 0 && timeOf(reports[at]) === time) return reports.with(at, sighting);
  return reports.toSpliced(at + 1, 0, sighting);
}

const opened = new Map<string, () => void>();
export function openReports(sighting: Sighting) {
  const id = idOf(sighting);
  if (opened.has(id)) return;
  const { sourceId, thread } = sighting.measurement;
  // Keep updates that arrive while Core's history is on its way.
  let pending: Sighting[] | undefined = [];
  function record(next: Sighting) {
    if (pending) pending.push(next);
    else useReports.setState(all => ({ [id]: include(all[id], next) }));
  }
  const current = desk.watchObservation(sourceId, thread, record);
  const earlier = desk.watchLateReport(sourceId, late => {
    if (!("region" in late) || late.measurement.thread !== thread) return;
    const { measurement, region, receivedAt } = late;
    record({ measurement, region, receivedAt });
  });
  const stop = () => { current(); earlier(); };
  opened.set(id, stop);
  desk.sightings(sourceId, thread).then(reports => {
    if (opened.get(id) !== stop) return;
    useReports.setState({ [id]: pending!.reduce(include, reports) });
    pending = undefined;
  }, () => {
    if (opened.get(id) !== stop) return;
    stop();
    opened.delete(id);
  });
}
function closeReports() {
  opened.forEach(stop => stop());
  opened.clear();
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
    closeReports();
    useReports.setState({}, true);
  }
  if (now.status === "live" && old.status !== "live") {
    const again = now.sightings.filter(sighting => opened.has(idOf(sighting)));
    closeReports();
    again.forEach(openReports);
  }
  if (now.sightings !== old.sightings) show();
});
useReports.subscribe(show);
useUi.subscribe((now, old) => { if (now.seen !== old.seen) show(); });

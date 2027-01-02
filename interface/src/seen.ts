// The Observations on show. The latest of each, or the last ones inside the stretch of time the operator picked.
import { create } from "zustand";
import { shallow } from "zustand/shallow";
import { desk, history, usePicture, type Sighting } from "./core";
import { idOf, timeOf } from "./sightings";
import { useUi } from "./ui";

export const useSeen = create<Sighting[]>(() => usePicture.getState().sightings);
const reports = history(timeOf);
export const useReports = reports.useRows;
export function openReports(sighting: Sighting) {
  const id = idOf(sighting);
  reports.open(id, add => {
    const { sourceId, thread } = sighting.measurement;
    const current = desk.watchObservation(sourceId, thread, add);
    const earlier = desk.watchLateReport(sourceId, late => {
      if (!("region" in late) || late.measurement.thread !== thread) return;
      const { measurement, region, receivedAt } = late;
      add({ measurement, region, receivedAt });
    });
    return { duringRead: "buffer", read: () => desk.sightings(sourceId, thread), stop() { current(); earlier(); } };
  });
}

function show() {
  const { from = -Infinity, to = Infinity } = useUi.getState().seen;
  const next = usePicture.getState().sightings.flatMap(latest => {
    if (timeOf(latest) <= to) return timeOf(latest) >= from ? [latest] : [];
    openReports(latest);
    const last = useReports.getState()[idOf(latest)]?.findLast(sighting => timeOf(sighting) <= to);
    return last && timeOf(last) >= from ? [last] : [];
  });
  if (!shallow(next, useSeen.getState())) useSeen.setState(next, true);
}
usePicture.subscribe(p => p.sightings, show);
useReports.subscribe(show);
useUi.subscribe(ui => ui.seen, show);

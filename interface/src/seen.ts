// The Observations on show. The latest of each, or the last ones inside the stretch of time the operator picked.
import { create } from "zustand";
import { desk, usePicture, type Sighting } from "./core";
import { idOf, timeOf } from "./sightings";
import { useUi } from "./ui";

export const useSeen = create<Sighting[]>(() => usePicture.getState().sightings);

const threads = new Map<string, Sighting[]>();
const loading = new Set<string>();
/** Core's record of one thread, read again only when it does not reach far enough. */
async function load(latest: Sighting) {
  const id = idOf(latest);
  if (loading.has(id)) return;
  loading.add(id);
  const { sourceId, thread } = latest.measurement;
  try {
    threads.set(id, await desk.sightings(sourceId, thread));
    show();
  } finally {
    loading.delete(id);
  }
}
function show() {
  const { from = -Infinity, to = Infinity } = useUi.getState().seen;
  const { sightings } = usePicture.getState();
  const next = sightings.flatMap(latest => {
    if (timeOf(latest) <= to) return timeOf(latest) >= from ? [latest] : [];
    const thread = threads.get(idOf(latest));
    if (!thread || timeOf(thread.at(-1)!) <= to) void load(latest);
    const last = thread?.findLast(sighting => timeOf(sighting) <= to);
    return last && timeOf(last) >= from ? [last] : [];
  });
  const old = useSeen.getState();
  if (next.length !== old.length || next.some((sighting, i) => sighting !== old[i])) useSeen.setState(next, true);
}
usePicture.subscribe((now, old) => {
  if (now.run !== old.run) threads.clear();
  if (now.sightings !== old.sightings) show();
});
useUi.subscribe((now, old) => { if (now.seen !== old.seen) show(); });

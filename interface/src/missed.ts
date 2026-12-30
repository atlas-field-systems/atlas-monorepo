// What happened while this page had lost Core.
import { desk, type Event, type useOutage } from "./core";
import { describe } from "./describe";
import { timeOf } from "./work";

export type Outage = NonNullable<ReturnType<typeof useOutage.getState>["last"]>;
/** When Core was gone, and what Activity has to show for it. */
export type Missed = { from: number; to: number; events: Event[]; /** How many things went wrong and still are. */ failed?: number };
/** This device leaving and coming back is the outage itself. */
const own = (event: Event) => event.type === "connected" && event.actor.id === desk.session.id || event.type === "disconnected" && event.session.id === desk.session.id;

/** A computer that slept did not notice losing Core until it woke. Core wrote down when it went. */
export function missedDuring({ events, durationMs }: Outage): Missed {
  const times = events.filter(own).map(timeOf), to = Math.max(...times);
  return { from: Math.min(to - durationMs, ...times), to, events: events.filter(event => !own(event) && describe(event, id => id ?? "", id => id)) };
}

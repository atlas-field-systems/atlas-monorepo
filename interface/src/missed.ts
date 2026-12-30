// What happened while this page had lost Core.
import { desk, type Event } from "./core";
import { describe } from "./describe";
import { timeOf } from "./work";

/** Where it sits in the Run's activity feed, and when Core was gone. */
export type Missed = { after: number; through: number; from: number; to: number; /** How many things went wrong and still are. */ failed?: number };
/** This device leaving and coming back is the outage itself. */
const own = (event: Event) => event.type === "connected" && event.actor.id === desk.session.id || event.type === "disconnected" && event.session.id === desk.session.id;

/** A computer that slept did not notice losing Core until it woke. Core wrote down when it went. */
export function missedDuring({ after, through, durationMs }: NonNullable<typeof desk.outage>, events: Event[]): Missed {
  const times = events.slice(after, through).filter(own).map(timeOf), to = Math.max(...times);
  return { after, through, from: Math.min(to - durationMs, ...times), to };
}
/** The lines Activity has for it. */
export const missedIn = (events: Event[], { after, through }: Missed) =>
  events.slice(after, through).filter(event => !own(event) && describe(event, id => id ?? "", id => id));

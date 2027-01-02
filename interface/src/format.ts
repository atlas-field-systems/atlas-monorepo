import { create } from "zustand";
import type { Point } from "./geo";
import type { Task } from "./core";

/** The time zone at the middle of the map. Every local time on the page uses it. */
export const useZone = create(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
const formatsFor = (timeZone: string) => ({
  clock: new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit" }),
  minute: new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }),
  name: new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }),
  offset: new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }),
});
let formats = formatsFor(useZone.getState());
useZone.subscribe(zone => { formats = formatsFor(zone); });
const zonePart = (format: Intl.DateTimeFormat, time: number) => format.formatToParts(time).find(p => p.type === "timeZoneName")!.value;
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
export const whole = (value: number) => integer.format(value);

export const clock = (time: number) => formats.clock.format(time);
/** A stretch of time in words. An open end means the start of the Run, or now. */
export const stretch = ({ from, to }: { from?: number; to?: number }) =>
  from === undefined ? "until " + clock(to!) : `${clock(from)} to ${to === undefined ? "now" : clock(to)}`;
export const minute = (time: number) => formats.minute.format(time);
export const zoneName = (time: number) => zonePart(formats.name, time);
/** How far the map's local time is ahead of UTC, in milliseconds. */
function zoneOffset(time: number) {
  const [, sign, hours, minutes] = /([+-])(\d+):(\d+)/.exec(zonePart(formats.offset, time)) ?? ["", "+", "0", "0"];
  return Number(sign + 1) * (Number(hours) * 60 + Number(minutes)) * 60_000;
}
const steps = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].map(s => s * 1000);
/** Round local times between two moments, at least `apart` milliseconds from each other. */
export function ticksOf(from: number, to: number, apart: number) {
  const step = steps.find(s => s > apart) ?? steps.at(-1)!;
  const zone = -zoneOffset(to);
  const ticks: number[] = [];
  for (let t = Math.ceil((from - zone) / step) * step + zone; t < to; t += step) ticks.push(t);
  return { step, ticks };
}
export const zulu = (time: number) => new Date(time).toISOString().slice(11, 19) + "Z";
export const meters = (value: number) => whole(value) + " m";
export const degrees = (value: number) => String(Math.round(value) % 360).padStart(3, "0") + "°";
export const coordinates = ({ latitude, longitude }: Point) => [latitude.toFixed(5), longitude.toFixed(5)];
export const place = (point: Point) => coordinates(point).join(", ");
export const distance = (value: number) => value < 1000 ? whole(value) + " m" : (value / 1000).toFixed(value < 10_000 ? 2 : 1) + " km";
export const speed = (value: number | undefined) => value === undefined ? "Unknown" : value.toFixed(1) + " m/s";

export function span(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + " s";
  if (s < 3600) return Math.floor(s / 60) + " min " + String(s % 60).padStart(2, "0") + " s";
  return Math.floor(s / 3600) + " h " + String(Math.floor((s % 3600) / 60)).padStart(2, "0") + " min";
}
export function age(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 100 ? s + " s" : s < 5400 ? Math.round(s / 60) + " min" : (s / 3600).toFixed(1) + " h";
}
export function reportAge(now: number, measuredAt: string) {
  const time = Date.parse(measuredAt);
  // A new report can arrive between the page's one-second ticks.
  if (time > now && time > Date.now()) return "Clock ahead";
  return age(now - time);
}
const ordinals = new Intl.PluralRules("en", { type: "ordinal" });
const suffix: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "st", two: "nd", few: "rd" };
export const ordinal = (n: number) => n + (suffix[ordinals.select(n)] ?? "th");
export const commandName = { "move-to": "Move", takeoff: "Take off", "return-home": "Return home", land: "Land" } as const;
export const taskName = ({ action, id }: Pick<Task, "id" | "action">) => commandName[action.command] + " " + id;

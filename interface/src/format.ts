import type { Point } from "./geo";

const clockFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const minuteFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export const clock = (time: number) => clockFormat.format(time);
export const minute = (time: number) => minuteFormat.format(time);
export const zulu = (time: number) => new Date(time).toISOString().slice(11, 19) + "Z";
export const meters = (value: number) => whole.format(value) + " m";
export const degrees = (value: number) => String(Math.round(value) % 360).padStart(3, "0") + "°";
export const place = ({ latitude, longitude }: Point) => latitude.toFixed(5) + ", " + longitude.toFixed(5);
export const distance = (value: number) => value < 1000 ? whole.format(value) + " m" : (value / 1000).toFixed(value < 10_000 ? 2 : 1) + " km";
export const speed = (value: number) => value.toFixed(1) + " m/s";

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
export const commandName = { "move-to": "Move", takeoff: "Take off", "return-home": "Return home", land: "Land" } as const;

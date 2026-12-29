// What Core says about itself and who is connected. Core only answers this when asked, so it is read while the System page is open.
import type { Api } from "@atlas-field-systems/api";
import { useEffect } from "react";
import { create } from "zustand";
import { desk, useEvents, type Event } from "./core";
import { send } from "./work";

export type Device = Api["Device"];
type Sources = Awaited<ReturnType<typeof desk.mapInfo>>;
export type SourceId = keyof Sources;
type System = { devices: Device[]; service?: Api["ServiceStatus"] & { startedAt: number }; sources?: Sources; keys?: Awaited<ReturnType<typeof desk.mapProviders>> };
export const useSystem = create<System>(() => ({ devices: [] }));

async function read() {
  if (desk.status() !== "live") return;
  const [devices, service] = await Promise.all([send({ type: "devices" }), send({ type: "service" })]);
  if ("devices" in devices) useSystem.setState({ devices: devices.devices });
  if ("status" in service) useSystem.setState({ service: { ...service.status, startedAt: Date.now() - service.status.uptimeMs } });
}
const refresh = () => { read().catch(() => {}); }; // The next reading asks again.
const joins = (event: Event) => event.type === "connected" || event.type === "disconnected";

export function useSystemFeed(open: boolean) {
  useEffect(() => {
    if (!open) return;
    refresh();
    void Promise.all([desk.mapInfo(), desk.mapProviders()]).then(([sources, keys]) => useSystem.setState({ sources, keys }));
    const timer = setInterval(refresh, 5000);
    const stop = useEvents.subscribe((events, old) => { if (events.slice(old.length).some(joins)) refresh(); });
    return () => { clearInterval(timer); stop(); };
  }, [open]);
}

export const sourceName = { openfreemap: "OpenFreeMap", mapterhorn: "Mapterhorn" } as const;
export const supplies = { tiles: "Roads and names", terrain: "Ground height" } as const;

type Change = Extract<Event, { type: "management" }>;
/** Everything asked of a Gateway, each with its latest outcome, oldest first. */
export function changesTo(events: Event[], gatewayId: string) {
  const changes = new Map<string, Change>();
  for (const event of events) if (event.type === "management" && event.gatewayId === gatewayId) changes.set(event.managementId, event);
  return [...changes.values()];
}
/** The events that concern one connected thing, by its ID. */
export function concerns(event: Event, id: string) {
  return "gatewayId" in event && event.gatewayId === id || "pluginId" in event && event.pluginId === id
    || event.type === "disconnected" && event.session.id === id
    || typeof event.actor === "object" && event.actor.id === id;
}
/** Changes to the system itself, apart from the work in the field. */
export const isChange = (event: Event) =>
  ["started", "management", "pluginControl", "providersSelected", "areaSelected"].includes(event.type) || event.type === "disconnected" && event.actor !== "core";

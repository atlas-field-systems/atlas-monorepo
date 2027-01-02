// What Core says about itself and who is connected. Core only answers this when asked, so it is read while the System page is open.
import type { Api } from "@atlas-field-systems/api";
import { useEffect } from "react";
import { create } from "zustand";
import { desk, hasRole, useActivity, type Event } from "./core";

type Device = Api["Device"];
export type ApiKey = Api["KeyMetadata"];
export const roleName = { observer: "Observer", operator: "Operator", admin: "Admin" } as const;
type Sources = Awaited<ReturnType<typeof desk.mapInfo>>;
export type SourceId = keyof Sources;
type System = { devices: Device[]; service?: Api["ServiceStatus"] & { startedAt: number }; sources?: Sources; /** Only an Admin of a normal Run gets these. */ accounts?: Api["Account"][]; apiKeys?: ApiKey[]; /** A new key, while it shows for the only time. */ issued?: Api["KeyCreated"]; keys?: Awaited<ReturnType<typeof desk.mapProviders>> };
export const useSystem = create<System>(() => ({ devices: [] }));

export async function readAccess() {
  const [people, programs] = await Promise.all([desk.send({ type: "listAccounts" }), desk.send({ type: "listKeys" })]);
  if ("accounts" in people && "keys" in programs) useSystem.setState({ accounts: people.accounts, apiKeys: programs.keys });
}
async function read() {
  if (desk.status() !== "live") return;
  const [devices, service] = await Promise.all([hasRole("operator") ? desk.send({ type: "devices" }) : undefined, desk.send({ type: "service" }),
    hasRole("admin") && desk.mode !== "open" ? readAccess() : undefined]);
  if (devices && "devices" in devices) useSystem.setState({ devices: devices.devices });
  if ("status" in service) useSystem.setState({ service: { ...service.status, startedAt: Date.now() - service.status.uptimeMs } });
  const [sources, keys] = await Promise.all([desk.mapInfo(), hasRole("admin") ? desk.mapProviders() : undefined]);
  useSystem.setState({ sources, keys });
}
const refresh = () => { read().catch(() => {}); }; // The next reading asks again.
const joins = (event: Event) => event.type === "connected" || event.type === "disconnected";

export function useSystemFeed(open: boolean) {
  useEffect(() => {
    if (!open) return;
    refresh();
    const timer = setInterval(refresh, 5000);
    const stop = useActivity.subscribe(({ batch }) => { if (batch?.events.some(joins)) refresh(); });
    return () => { clearInterval(timer); stop(); };
  }, [open]);
}

export const sourceName = { openfreemap: "OpenFreeMap", mapterhorn: "Mapterhorn" } as const;
export const supplies = { tiles: "Roads and names", terrain: "Ground height" } as const;

type Change = Extract<Event, { type: "management" }>;
export type Edit = { value: string; outcome: Change["outcome"]; unused: boolean };
/** A reply updates the request in place. The order of requests decides which settings a restart picked up. */
export function changesTo(events: Event[], gatewayId: string) {
  const requests = new Map<string, Change>();
  for (const event of events) if (event.type === "management" && event.gatewayId === gatewayId) requests.set(event.managementId, event);
  const changes = [...requests.values()];
  const restart = changes.findLastIndex(c => c.action.type === "restart" && c.outcome.status === "succeeded");
  const edits = { gateway: new Map<string, Edit>(), fieldlink: new Map<string, Edit>() };
  let restarting = false;
  changes.forEach((last, i) => {
    const { action, outcome } = last;
    if (action.type === "edit") edits[action.target].set(action.setting, { value: String(action.value), outcome, unused: i > restart && outcome.status === "succeeded" });
    else if (outcome.status === "relayed") restarting = true;
  });
  return { edits, restarting };
}
/** The events that concern one connected thing, by its ID. */
export function concerns(event: Event, id: string) {
  return "gatewayId" in event && event.gatewayId === id || "pluginId" in event && event.pluginId === id
    || event.type === "disconnected" && event.session.id === id
    || typeof event.actor === "object" && event.actor.id === id;
}
/** Changes to the system itself, apart from the work in the field. */
export const isChange = (event: Event) =>
  ["started", "management", "managementSummary", "pluginControl", "providersSelected", "areaSelected"].includes(event.type) || event.type === "disconnected" && event.actor !== "core";

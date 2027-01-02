import { z } from "zod";
import { isTaskUpdate, type Position, type TaskUpdate } from "@atlas-field-systems/protocol";
import { assignment, work, type Assignment, type Declaration, type Report, type Work } from "@atlas-field-systems/gateway/sdk";
import type { connect } from "@atlas-field-systems/client";
import { action, link, position, type Action, type Link, type Setup } from "./setup.ts";

export * from "./setup.ts";
export type Key = string;
export type Mode = Rover["mode"];
export type Target = { rover: Key; task: string };
export type Rover = Setup["rovers"][number] & { explicit?: boolean; description?: Declaration["description"] };
export type Gateway = Setup["gateways"][number];
export type Profile = Setup["profiles"][number];
export type Conditions = Profile["up"];
export type RoverAction = Exclude<Extract<Action, { rover: string }>, { kind: "connect" | "disconnect" | "recall" }>;
export type Desk = Awaited<ReturnType<typeof connect>>;

const stamp = { id: z.number(), actor: z.string(), at: z.string() };
export const receipt = z.discriminatedUnion("applied", [
  z.object({ ...stamp, applied: z.literal(true) }),
  z.object({ ...stamp, applied: z.literal(false), reason: z.string() }),
]);
export type Receipt = z.infer<typeof receipt>;

const update = z.custom<TaskUpdate>(isTaskUpdate);
const readings = {
  key: z.string(), position, enabled: z.boolean(), airborne: z.boolean().optional(),
  battery: z.number().optional(), elevation: z.number().optional(), radarThread: z.number().optional(),
  queue: z.array(z.string()), latest: z.array(update),
};
export const atRover = z.union([
  z.object({ ...readings, assignment, received: z.optional(work), awaitingReassignment: z.literal(false).optional() }),
  z.object({ ...readings, assignment: z.undefined().optional(), received: z.never().optional(), awaitingReassignment: z.boolean().optional() }),
]);
export type AtRover = z.infer<typeof atRover>;

/** The rover keeps its physical state and readings across registrations. Work belongs to one assignment. */
export function resetWork(rover: AtRover, assignment?: Assignment): AtRover {
  const { key, enabled, position, airborne, battery, elevation } = rover;
  return {
    key, enabled, position, airborne, battery, elevation,
    ...(assignment
      ? { assignment, awaitingReassignment: false }
      : { awaitingReassignment: Boolean(rover.assignment || rover.awaitingReassignment) }),
    queue: [],
    latest: [],
  };
}

export type Picture = Pick<Desk["current"], "assets" | "gateways"> & Partial<Pick<Desk["current"], "tasks" | "observations">>;
const traffic = z.object({ bytesPerSecond: z.number(), dropped: z.number() });
export const measurement = z.object({ link, up: traffic, down: traffic, intervalMs: z.number() });
export type Measurement = z.infer<typeof measurement>;
export const forwarded = z.object({
  assetId: z.string(), reportId: z.string(), receivedAt: z.string(), forwardedAt: z.string(),
});
export const gatewayReceipt = forwarded.extend({ source: z.literal("gateway"), gateway: z.string() });
export type GatewayReceipt = z.infer<typeof gatewayReceipt>;
export const item = z.union([
  z.object({ source: z.literal("control"), action, receipt }),
  z.object({ source: z.literal("rover"), key: z.string(), reportId: z.string(), update: update.optional(), position: position.optional() }),
  gatewayReceipt,
  z.object({ source: z.literal("core"), task: z.string(), state: z.enum(["pending", "queued", "running", "done", "cancelled", "failed"]) }),
  z.object({ source: z.literal("core"), key: z.string(), contact: z.enum(["yes", "no", "unknown"]) }),
]);
export type TraceItem = z.infer<typeof item>;
export type Snapshot = {
  run: string;
  interfaceUrl: string;
  gatewayIds: Record<Key, string>;
  measurements: Measurement[];
  handoffs: { link: Link; receipt: GatewayReceipt }[];
  setup: Setup;
  rovers: AtRover[];
  cuts: Link[];
  patrol?: { id: string; allowed: boolean };
  core: { status: ReturnType<Desk["status"]>; picture: Picture };
};
export type Entry = { seq: number; run: string; at: string; item: TraceItem };
export type Frame = Snapshot & { cursor: number; recent: Entry[] };
export interface Playground {
  watch(): AsyncIterable<Frame>;
  act(run: string, action: Action): Promise<Receipt>;
}

export type Traffic = z.infer<typeof traffic>;
export type RoverEvent = { state: AtRover; sentAt?: number; packet?: Report; work?: Work; report?: Extract<TraceItem, { source: "rover" }> };
export type Reply = { id: number; error?: string };
export type DeviceAction = RoverAction | ({ rover: Key } & (
  | { kind: "apply" | "cancel" }
  | { kind: "fix"; position?: Position; measuredAt?: string }
  | { kind: "availability"; commands: Declaration["availableCommands"] }
  | { kind: "report"; packet: Report }
));
export type RoverRequest = { id: number; action: DeviceAction };
export type RoverInput = RoverRequest | { run: string } | { point: Position; height: number };
export type RoverMessage = RoverEvent | Reply;

export const clear: Conditions = { delayMs: 0, jitterMs: 0, lossPercent: 0, rateKbps: 0 };
export const empty: Setup = { gateways: [], rovers: [], profiles: [], people: [] };
export const twoRovers: Setup & { gateways: [Gateway]; rovers: [Rover, Rover] } = {
  ...empty,
  gateways: [{ key: "north", name: "North" }],
  rovers: [
    {
      key: "scout",
      name: "Scout",
      mode: "auto",
      via: "north",
      staged: false,
      route: [
        { latitude: 35, longitude: -81 },
        { latitude: 35, longitude: -80.998 },
        { latitude: 35.001, longitude: -80.998 },
        { latitude: 35.001, longitude: -81 },
      ],
    },
    {
      key: "mule",
      name: "Mule",
      mode: "auto",
      via: "north",
      staged: false,
      route: [{ latitude: 35.002, longitude: -81.001 }],
    },
  ],
};

import type { Position, TaskId, TaskUpdate, Execution, Contact } from "@atlas-field-systems/protocol";
import type { Assignment, Work } from "@atlas-field-systems/gateway/sdk";
import type { connect } from "@atlas-field-systems/client";

export type Key = string;
export type Link = { kind: "field"; rover: Key } | { kind: "uplink"; gateway: Key };
export type Mode = "auto" | "manual";
export type Rover = {
  key: Key;
  name: string;
  via: Key;
  type?: "rover" | "quadcopter" | "sensor";
  route: [Position, ...Position[]];
  mode: Mode;
  staged: boolean;
};
export type Gateway = { key: Key; name: string };
export type Setup = { gateways: Gateway[]; rovers: Rover[]; profiles: Profile[]; people: string[] };
export type Target = { rover: Key; task: TaskId };
export type Action =
  | { kind: "join" | "leave"; name: string }
  | { kind: "patrol"; connected: boolean }
  | { kind: "recall"; rover: Key }
  | { kind: "battery"; rover: Key; percentage: number }
  | { kind: "tilt"; rover: Key; elevation: number }
  | { kind: "observe"; rover: Key; sensor: "camera" | "radar"; confidence: number }
  | { kind: "profile"; profile: Profile }
  | { kind: "load"; setup: Setup }
  | { kind: "addGateway"; gateway: Gateway }
  | { kind: "addRover"; rover: Rover }
  | { kind: "connect" | "disconnect"; rover: Key }
  | { kind: "mode"; rover: Key; mode: Mode }
  | { kind: "move"; rover: Key; position: Position }
  | { kind: "confirm"; rover: Key; order: TaskId[] }
  | ({ kind: "start" | "finish" } & Target)
  | ({ kind: "fail"; reason: string } & Target)
  | { kind: "cut" | "restore"; link: Link };

export type Receipt = { id: number; actor: string; at: string } & (
  { applied: true } | { applied: false; reason: string }
);

export type Desk = Awaited<ReturnType<typeof connect>>;
export type AtRover = {
  key: Key;
  assignment?: Assignment;
  position: Position;
  enabled: boolean;
  airborne?: boolean;
  battery?: number;
  elevation?: number;
  radarThread?: number;
  received?: Work;
  queue: TaskId[];
  latest: TaskUpdate[];
};
export type Picture = Pick<ReturnType<Desk["picture"]>, "assets" | "gateways" | "tasks" | "observations">;
export type Snapshot = {
  run: string;
  interfaceUrl: string;
  measurements: Measurement[];
  setup: Setup;
  rovers: AtRover[];
  cuts: Link[];
  patrol?: { id: string; allowed: boolean };
  core: { status: ReturnType<Desk["status"]>; picture: Picture };
};
export type TraceItem =
  | { source: "control"; action: Action; receipt: Receipt }
  | { source: "rover"; key: Key; reportId: string; update?: TaskUpdate; position?: Position }
  | { source: "gateway"; gateway: Key; reportId: string; receivedAt: string; forwardedAt: string }
  | { source: "core"; task: TaskId; state: Execution["state"] }
  | { source: "core"; key: Key; contact: Contact["status"] };
export type Entry = { seq: number; run: string; at: string; item: TraceItem };
export type Frame = Snapshot & { cursor: number; recent: Entry[] };
export interface Playground {
  watch(): AsyncIterable<Frame>;
  act(run: string, action: Action): Promise<Receipt>;
}

export type Conditions = { delayMs: number; jitterMs: number; lossPercent: number; rateKbps: number };
export type Profile = { link: Link; up: Conditions; down: Conditions };
export type Traffic = { bytesPerSecond: number; dropped: number };
export type Measurement = { link: Link; up: Traffic; down: Traffic; intervalMs: number };
export type RoverAction = Extract<Action, { kind: "battery" | "tilt" | "observe" | "mode" | "move" | "confirm" | "start" | "finish" | "fail" }>;
export type RoverEvent = { state: AtRover; report?: Extract<TraceItem, { source: "rover" }> };
export type Reply = { id: number; error?: string };
export type RoverRequest = { id: number; action: RoverAction };
export type RoverMessage = RoverEvent | Reply;

export function sameLink(a: Link, b: Link) {
  return a.kind === "field"
    ? b.kind === "field" && a.rover === b.rover
    : b.kind === "uplink" && a.gateway === b.gateway;
}
export const clear: Conditions = { delayMs: 0, jitterMs: 0, lossPercent: 0, rateKbps: 0 };
export const empty: Setup = { gateways: [], rovers: [], profiles: [], people: [] };
function asset(key: string, name: string, latitude: number, longitude: number, patrol: boolean): Rover {
  return {
    key,
    name,
    mode: "auto",
    via: "north",
    staged: false,
    route: patrol ? [
      { latitude, longitude },
      { latitude, longitude: longitude + 0.002 },
      { latitude: latitude + 0.001, longitude: longitude + 0.002 },
      { latitude: latitude + 0.001, longitude },
    ] : [{ latitude, longitude }],
  };
}
export const twoRovers: Setup = {
  ...empty,
  gateways: [{ key: "north", name: "North" }],
  rovers: [asset("scout", "Scout", 35, -81, true), asset("mule", "Mule", 35.002, -81.001, false)],
};

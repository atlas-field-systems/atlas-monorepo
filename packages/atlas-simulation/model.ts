import type { Position, TaskId, TaskUpdate, Execution, Contact } from "@atlas-field-systems/protocol";
import type { Assignment, Work, Report, Declaration } from "@atlas-field-systems/gateway/sdk";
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
  explicit?: boolean;
  description?: Declaration["description"];
};
export type Gateway = { key: Key; name: string };
export type Setup = { gateways: Gateway[]; rovers: Rover[]; profiles: Profile[]; people: string[] };
export type Target = { rover: Key; task: TaskId };
export type RoverAction =
  | { kind: "battery"; rover: Key; percentage: number }
  | { kind: "tilt"; rover: Key; elevation: number }
  | { kind: "observe"; rover: Key; sensor: "camera" | "radar"; confidence: number }
  | { kind: "mode"; rover: Key; mode: Mode }
  | { kind: "move"; rover: Key; position: Position }
  | { kind: "confirm"; rover: Key; order: TaskId[] }
  | ({ kind: "start" | "finish" } & Target)
  | ({ kind: "fail"; reason: string } & Target);
export type Action =
  | RoverAction
  | { kind: "join" | "leave"; name: string }
  | { kind: "patrol"; connected: boolean }
  | { kind: "recall"; rover: Key }
  | { kind: "profile"; profile: Profile }
  | { kind: "load"; setup: Setup }
  | { kind: "addGateway"; gateway: Gateway }
  | { kind: "addRover"; rover: Rover }
  | { kind: "connect" | "disconnect"; rover: Key }
  | { kind: "cut" | "restore"; link: Link };

export type Receipt = { id: number; actor: string; at: string } & (
  { applied: true } | { applied: false; reason: string }
);

export type Desk = Awaited<ReturnType<typeof connect>>;
export type AtRover = {
  key: Key;
  position: Position;
  enabled: boolean;
  airborne?: boolean;
  battery?: number;
  elevation?: number;
  radarThread?: number;
  queue: TaskId[];
  latest: TaskUpdate[];
} & (
  | { assignment: Assignment; received?: Work; awaitingReassignment?: false }
  | { assignment?: undefined; received?: never; awaitingReassignment?: boolean }
);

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

export type Picture = Pick<ReturnType<Desk["picture"]>, "assets" | "gateways" | "tasks" | "observations">;
export type GatewayReceipt = {
  source: "gateway";
  gateway: Key;
  assetId: Assignment["assetId"];
  reportId: string;
  receivedAt: string;
  forwardedAt: string;
};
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
export type TraceItem =
  | { source: "control"; action: Action; receipt: Receipt }
  | { source: "rover"; key: Key; reportId: string; update?: TaskUpdate; position?: Position }
  | GatewayReceipt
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

export function sameLink(a: Link, b: Link) {
  return a.kind === "field"
    ? b.kind === "field" && a.rover === b.rover
    : b.kind === "uplink" && a.gateway === b.gateway;
}
export const clear: Conditions = { delayMs: 0, jitterMs: 0, lossPercent: 0, rateKbps: 0 };
export const empty: Setup = { gateways: [], rovers: [], profiles: [], people: [] };
export const twoRovers: Setup = {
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

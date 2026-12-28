import type { Asset, AssetId, AssetReport, Availability, Contact } from "@atlas-field-systems/protocol";

export type Declaration = Pick<Asset, "name" | "description"> & { availableCommands: Availability };
export type Assignment = { run: string; assetId: AssetId; lastThread: number };
export type Report = {
  reportId: string;
  measurement: Extract<AssetReport, { report: "position" }>;
};

export interface Gateway {
  register(localId: string, asset: Declaration): Promise<Assignment>;
  availability(localId: string, availableCommands: Availability): Promise<void>;
  contact(localId: string, status: Exclude<Contact["status"], "unknown">): Promise<void>;
  report(localId: string, report: Report): Promise<void>;
}

export type FieldlinkFactory = (options: Record<string, string>) => Fieldlink;

export interface Fieldlink {
  start(gateway: Gateway): Promise<void>;
}

export interface AssetEnd {
  assignment: Assignment;
  availability(availableCommands: Availability): void;
  report(report: Report): void;
}

import type { Diagnostic, Setting, Value, Asset, AssetId, Report as Measurement, Availability, ConfirmedQueue, Contact, Task, TaskUpdate } from "@atlas-field-systems/protocol";

export type Declaration = Pick<Asset, "name" | "description"> & { availableCommands: Availability };
export type Assignment = { run: string; assetId: AssetId; lastThread: number };
export type Work = {
  tasks: Pick<Task, "id" | "action">[];
  cancellations: Task["id"][];
  requestedSettings: Asset["requestedSettings"];
};
export type Report = { reportId: string } & (
  | { measurement: Measurement }
  | { upload: { name: string; note?: string; bytes: Uint8Array } }
  | { queue: ConfirmedQueue }
  | { update: TaskUpdate }
);

export interface Gateway {
  health(ready: boolean, reason?: string): Promise<void>;
  // No assignment yet means retry. A rejected declaration carries a reason.
  register(localId: string, asset: Declaration, previous?: Assignment): Promise<Assignment | undefined>;
  availability(localId: string, availableCommands: Availability): Promise<void>;
  contact(localId: string, status: Exclude<Contact["status"], "unknown">): Promise<void>;
  backlog(localId: string, fieldlinkPending: boolean): Promise<void>;
  report(localId: string, report: Report): Promise<void>;
}

export interface FieldlinkModule {
  options: { name: string; label: string; path?: boolean }[];
  default: FieldlinkFactory;
}

export type FieldlinkFactory = (options: Record<string, string>) => Fieldlink;

export interface Fieldlink {
  type: string;
  settings: Record<string, Setting>;
  edit(name: string, value: Value): void;
  diagnostics(): Record<string, Diagnostic>;
  stop(): Promise<void>;
  reset(): void;
  send(localId: string, work: Work): void;
  start(gateway: Gateway): Promise<void>;
}

export interface AssetEnd {
  switched: boolean;
  nextThread(): number;
  assignment: Assignment;
  work: AsyncIterable<Work>;
  availability(availableCommands: Availability): void;
  report(report: Report): void;
}

import * as z from "zod/mini";
import { isCommand } from "@atlas-field-systems/protocol/command";
import type {
  Diagnostic, Setting, Value, Asset, Report as Measurement, Availability, Command, ConfirmedQueue, Contact, TaskUpdate,
} from "@atlas-field-systems/protocol";

export type Declaration = Pick<Asset, "name" | "description"> & { availableCommands: Availability };
export const assignment = z.object({ run: z.string(), assetId: z.string(), lastThread: z.number() });
export const work = z.object({
  tasks: z.array(z.object({ id: z.string(), action: z.custom<Command>(isCommand) })),
  cancellations: z.array(z.string()),
  requestedSettings: z.object({ pause: z.optional(z.boolean()) }),
});
export type Assignment = z.infer<typeof assignment>;
export type Work = z.infer<typeof work>;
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
  type: string;
  options: { name: string; label: string; path?: boolean }[];
  default: FieldlinkFactory;
}

export type FieldlinkFactory = (options: Record<string, string>) => Fieldlink;

export interface Fieldlink {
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

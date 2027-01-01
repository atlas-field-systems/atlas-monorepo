import * as z from "zod/mini";
import type { Api } from "@atlas-field-systems/api";

export const server = z.object({
  mode: z.enum(["open", "normal"]), port: z.number(), interfaces: z.optional(z.array(z.string())),
});
export const configuration = z.extend(server, {
  container: z.string(), network: z.string(), ca: z.string(), tls: z.optional(z.string()),
  address: z.optional(z.string()), image: z.optional(z.string()), data: z.optional(z.string()),
});
export type Core = z.infer<typeof configuration>;
export type LocalRequest = { type: "inspectRun" } | { type: "endRun"; run: string; stop: boolean }
  | Api["ResetPasswordRequest"] | (Api["CreateAccountRequest"] & { role: "admin" });

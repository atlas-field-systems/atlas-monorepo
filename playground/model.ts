import { z } from "zod";
import { isRecords } from "@atlas-field-systems/api";
import { atRover, gatewayReceipt, item, link, measurement, setup, type Frame, type Picture } from "@atlas-field-systems/simulation/asset";

export * from "@atlas-field-systems/simulation/asset";

export const frame = z.object({
  run: z.string(), interfaceUrl: z.string(), setup, cursor: z.number(),
  gatewayIds: z.record(z.string(), z.string()), rovers: z.array(atRover), cuts: z.array(link),
  measurements: z.array(measurement), handoffs: z.array(z.object({ link, receipt: gatewayReceipt })),
  patrol: z.object({ id: z.string(), allowed: z.boolean() }).optional(),
  core: z.object({ status: z.enum(["live", "stale", "closed"]), picture: z.custom<Picture>(isRecords) }),
  recent: z.array(z.object({ seq: z.number(), run: z.string(), at: z.string(), item })),
}) satisfies z.ZodType<Frame>;

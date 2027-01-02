import { z } from "zod";

const key = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/, "Use letters, digits, underscores or hyphens");
export const name = z.string().trim().min(1);
const mode = z.enum(["auto", "manual"]);
export const position = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  altitude: z.number().optional(),
});
const gateway = z.object({ key, name });
export const device = z.object({
  key,
  name,
  via: key,
  type: z.enum(["rover", "quadcopter", "sensor"]).optional(),
  route: z.tuple([position], position),
  mode,
  staged: z.boolean(),
});
const rover = device.refine(r => !r.type || r.type === "rover" || (r.route.length === 1 && r.route[0].altitude !== undefined),
  "Supply one starting Position with altitude for a quadcopter or sensor");
export const link = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("field"), rover: key }),
  z.object({ kind: z.literal("uplink"), gateway: key }),
]);
export type Link = z.infer<typeof link>;
export const linkKey = (link: Link) => link.kind === "field" ? "field/" + link.rover : "uplink/" + link.gateway;
export const sameLink = (a: Link, b: Link) => linkKey(a) === linkKey(b);

const conditions = z
  .object({
    delayMs: z.number().nonnegative(),
    jitterMs: z.number().nonnegative(),
    lossPercent: z.number().min(0).max(100),
    rateKbps: z.number().nonnegative(),
  })
  .refine((c) => !c.jitterMs || c.delayMs > 0, "Set a delay before adding jitter");
const profile = z.object({ link, up: conditions, down: conditions });
export const setup = z
  .object({
    gateways: z.array(gateway),
    rovers: z.array(rover),
    people: z.array(name).default([]),
    profiles: z.array(profile).default([]),
  })
  .superRefine((value, ctx) => {
    const error = (message: string) => ctx.addIssue({ code: "custom", message });
    const gateways = new Set(value.gateways.map((g) => g.key));
    const rovers = new Set(value.rovers.map((r) => r.key));
    if (gateways.size !== value.gateways.length || rovers.size !== value.rovers.length)
      error("Give each Gateway and each rover a unique key");
    if (new Set(value.people).size !== value.people.length) error("That operator has already joined");
    for (const r of value.rovers) if (!gateways.has(r.via)) error("Unknown Gateway for " + r.name);
    const links = new Set<string>();
    for (const { link } of value.profiles) {
      if (!(link.kind === "field" ? rovers.has(link.rover) : gateways.has(link.gateway))) error("Unknown link");
      const id = linkKey(link);
      if (links.has(id)) error("Duplicate link profile");
      links.add(id);
    }
  });

export type Setup = z.infer<typeof setup>;

export const action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("load"), setup }),
  z.object({ kind: z.literal("addGateway"), gateway }),
  z.object({ kind: z.literal("addRover"), rover }),
  z.object({ kind: z.enum(["join", "leave"]), name }),
  z.object({ kind: z.literal("patrol"), connected: z.boolean() }),
  z.object({ kind: z.literal("recall"), rover: key }),
  z.object({ kind: z.literal("battery"), rover: key, percentage: z.number().min(0).max(100) }),
  z.object({ kind: z.literal("tilt"), rover: key, elevation: z.number().min(-90).max(90) }),
  z.object({ kind: z.literal("observe"), rover: key, sensor: z.enum(["camera", "radar"]), confidence: z.number().min(0).max(1) }),
  z.object({ kind: z.literal("profile"), profile }),
  z.object({ kind: z.enum(["cut", "restore"]), link }),
  z.object({ kind: z.literal("connect"), rover: key }),
  z.object({ kind: z.literal("disconnect"), rover: key }),
  z.object({ kind: z.literal("move"), rover: key, position }),
  z.object({ kind: z.literal("mode"), rover: key, mode }),
  z.object({ kind: z.literal("confirm"), rover: key, order: z.array(name) }),
  z.object({ kind: z.enum(["start", "finish"]), rover: key, task: name }),
  z.object({ kind: z.literal("fail"), rover: key, task: name, reason: name }),
]);
export type Action = z.infer<typeof action>;

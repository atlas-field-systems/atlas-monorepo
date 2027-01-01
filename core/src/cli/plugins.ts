import * as z from "zod/mini";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { isPluginOption, isText, type PluginOption } from "@atlas-field-systems/protocol";

export function docker(args: string[]) {
  return execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" }).trim();
}

export const installation = z.object({
  id: z.string(), image: z.string(), imageId: z.string(), api: z.number(), enabled: z.boolean(),
  settings: z.record(z.string(), z.union([z.string(), z.number()])), key: z.optional(z.string()),
});
export type Installation = z.infer<typeof installation>;

const imageInfo = z.object({
  Id: z.string(),
  Config: z.object({ Labels: z.nullish(z.record(z.string(), z.string())) }),
});
export function inspectImage(image: string) {
  const text = docker(["image", "inspect", "--format", "{{json .}}", "--", image]);
  const { Id, Config } = imageInfo.parse(JSON.parse(text));
  return { api: apiLabel(Config.Labels?.["org.atlas.api"]), imageId: Id, settings: Config.Labels?.["org.atlas.settings"] };
}

export function inspect(image: string) {
  const { api, imageId, settings } = inspectImage(image);
  const fields: unknown = JSON.parse(settings ?? "null");
  if (
    !Array.isArray(fields) ||
    !fields.every(isPluginOption) ||
    new Set(fields.map((f) => f.name)).size !== fields.length ||
    !fields.some((f) => f.name === "name" && f.kind === "text") ||
    fields.some((f) => f.kind === "choice" && !f.choices.includes(f.default))
  )
    throw Error("Expected org.atlas.settings with unique settings including a text name");
  return { api, imageId, fields };
}

function validSetting(field: PluginOption, value: unknown): value is string | number {
  if (field.kind === "number") return Number.isFinite(value);
  return (
    isText(value) &&
    (field.name !== "name" || !!value.trim()) &&
    (field.kind !== "choice" || field.choices.includes(value))
  );
}

export async function configure(
  fields: PluginOption[],
  previous: Installation["settings"] = {},
  mode: "prompt" | "update" = "prompt",
) {
  const lines = createInterface({ input: process.stdin });
  const answers = lines[Symbol.asyncIterator]();
  const settings: Installation["settings"] = {};
  Object.setPrototypeOf(settings, null);
  try {
    for (const field of fields) {
      const saved = Object.hasOwn(previous, field.name) ? previous[field.name] : field.default;
      const compatible = validSetting(field, saved);
      if (mode === "update" && compatible) {
        settings[field.name] = saved;
        continue;
      }
      const current = compatible ? saved : field.default;
      const choices = field.kind === "choice" ? " (" + field.choices.join(", ") + ")" : "";
      process.stderr.write(field.label + choices + " [" + current + "]: ");
      const answer = await answers.next();
      if (answer.done) throw Error("Missing input for " + field.label);
      const value =
        answer.value === ""
          ? current
          : field.kind === "number"
            ? Number(answer.value)
            : answer.value;
      if (!validSetting(field, value)) throw Error("Invalid setting: " + field.label);
      settings[field.name] = value;
    }
    return settings;
  } finally {
    lines.close();
  }
}

export function apiLabel(value = "") {
  const api = Number(value);
  if (!Number.isSafeInteger(api) || !/^\d+$/.test(value))
    throw Error("Expected an integer org.atlas.api label");
  return api;
}

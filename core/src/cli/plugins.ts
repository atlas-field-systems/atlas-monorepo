import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { isPluginOption, isText, type PluginOption } from "@atlas-field-systems/protocol";

export function docker(args: string[]) {
  return execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" }).trim();
}

export type Installation = {
  id: string;
  image: string;
  imageId: string;
  api: number;
  enabled: boolean;
  settings: Record<string, string | number>;
  key?: string;
};

export function inspect(image: string) {
  const info = JSON.parse(docker(["image", "inspect", "--format", "{{json .}}", "--", image]));
  const labels = info.Config.Labels;
  const api = apiLabel(labels?.["org.atlas.api"]);
  const fields: PluginOption[] = JSON.parse(labels["org.atlas.settings"] ?? "null");
  if (
    !Array.isArray(fields) ||
    !fields.every(isPluginOption) ||
    new Set(fields.map((f) => f.name)).size !== fields.length ||
    !fields.some((f) => f.name === "name" && f.kind === "text") ||
    fields.some((f) => f.kind === "choice" && !f.choices.includes(f.default))
  )
    throw Error("Expected org.atlas.settings with unique settings including a text name");
  return { api, imageId: info.Id as string, fields };
}

function validSetting(field: PluginOption, value: string | number) {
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
  const settings: Installation["settings"] = Object.create(null);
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

export function apiLabel(value: string) {
  const api = Number(value);
  if (!Number.isSafeInteger(api) || !/^\d+$/.test(value))
    throw Error("Expected an integer org.atlas.api label");
  return api;
}

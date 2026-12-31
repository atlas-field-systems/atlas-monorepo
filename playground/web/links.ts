import { clear, sameLink, type Action, type Conditions, type Frame, type Link, type Profile } from "../model.ts";
import { cut, element, time } from "./network.ts";

const slow: Conditions = { delayMs: 100, jitterMs: 25, lossPercent: 0, rateKbps: 1000 };
const fields = [
  ["delayMs", "Delay, ms"],
  ["jitterMs", "Jitter, ms"],
  ["lossPercent", "Loss, %"],
  ["rateKbps", "Rate, kbit/s"],
] as const;
const directions = ["up", "down"] as const;

function presetName(profile: Profile) {
  const both = (values: Conditions) => directions.every(d => fields.every(([key]) => profile[d][key] === values[key]));
  return both(clear) ? "Clear" : both(slow) ? "Slow" : "Custom";
}

function lastHandoff(frame: Frame, link: Link) {
  const sent = new Set<string>();
  if (link.kind === "field") {
    for (const { item } of frame.recent) {
      if (item.source === "rover" && item.key === link.rover) sent.add(item.reportId);
    }
  }
  const last = frame.recent.findLast(({ item }) => item.source === "gateway"
    && (link.kind === "field" ? sent.has(item.reportId) : item.gateway === link.gateway))?.item;
  return last?.source === "gateway" ? last : undefined;
}

export function linkEditor(act: (action: Action) => Promise<boolean>) {
  const form = document.querySelector<HTMLFormElement>("#profile")!;
  const preset = form.querySelector<HTMLSelectElement>("#preset")!;
  const advanced = form.querySelector<HTMLDetailsElement>("#advanced")!;
  const conditions = form.querySelector("#conditions")!;
  const inputs: { direction: "up" | "down"; key: keyof Conditions; input: HTMLInputElement }[] = [];
  const dirty = new Set<HTMLInputElement | HTMLSelectElement>();
  let link: Link;
  let run: string;

  for (const [key, label] of fields) {
    conditions.append(element("span", label));
    for (const direction of directions) {
      const input = element("input");
      input.type = "number";
      input.min = "0";
      input.step = "any";
      if (key === "lossPercent") input.max = "100";
      input.required = true;
      input.setAttribute("aria-label", (direction === "up" ? "Up " : "Down ") + label);
      input.oninput = () => {
        dirty.add(input);
        preset.value = "Custom";
      };
      inputs.push({ direction, key, input });
      conditions.append(input);
    }
  }

  preset.onchange = () => {
    dirty.add(preset);
    if (preset.value === "Custom") advanced.open = true;
    else {
      const values = preset.value === "Slow" ? slow : clear;
      for (const { key, input } of inputs) {
        input.value = String(values[key]);
        dirty.add(input);
      }
    }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    const profile = { link, up: { ...clear }, down: { ...clear } };
    for (const { direction, key, input } of inputs) profile[direction][key] = input.valueAsNumber;
    const submitted = Array.from(dirty, control => ({ control, value: control.value }));
    if (!await act({ kind: "profile", profile }) || link !== profile.link) return;
    for (const { control, value } of submitted) {
      if (control.value === value) dirty.delete(control);
    }
  };

  return (frame: Frame, target: Link, up: string, down: string) => {
    const profile = frame.setup.profiles.find(p => sameLink(p.link, target)) ?? { link: target, up: clear, down: clear };
    const presetLabel = presetName(profile);
    if (run !== frame.run || !sameLink(link, target)) {
      run = frame.run;
      link = target;
      dirty.clear();
      advanced.open = false;
    }
    if (!dirty.size) preset.value = presetLabel;
    for (const { direction, key, input } of inputs) {
      if (!dirty.has(input)) input.value = String(profile[direction][key]);
    }
    const lost = cut(frame, link);
    const toggle = document.querySelector<HTMLButtonElement>("#cut")!;
    toggle.textContent = lost ? "Restore" : "Cut";
    toggle.className = lost ? "primary" : "danger";
    toggle.onclick = () => act({ kind: lost ? "restore" : "cut", link });
    document.querySelector("#configured")!.textContent = presetLabel + (lost ? " · Cut" : "");
    document.querySelector("#up")!.textContent = "↑ " + up;
    document.querySelector("#down")!.textContent = "↓ " + down;
    const last = lastHandoff(frame, target);
    const handoff = document.querySelector("#handoff")!;
    handoff.textContent = last
      ? "Gateway received " + time(last.receivedAt) + " · Forwarded " + time(last.forwardedAt) + " UTC"
      : "";
    const sample = frame.measurements.find(m => sameLink(m.link, link));
    document.querySelector("#interval")!.textContent = "Measured" + (sample ? " · Last " + sample.intervalMs / 1000 + " s" : "");
    const traffic = document.querySelector("#traffic")!;
    traffic.replaceChildren();
    if (!sample) {
      traffic.append(element("span", "Waiting for sample"));
      return;
    }
    for (const d of directions) {
      const { bytesPerSecond, dropped } = sample[d];
      const row = element("div", "", "row");
      row.append(element("span", "To " + (d === "up" ? up : down)), element("b", Math.round(bytesPerSecond) + " B/s"),
        element("span", dropped + " dropped", dropped ? "hot" : ""));
      traffic.append(row);
    }
  };
}

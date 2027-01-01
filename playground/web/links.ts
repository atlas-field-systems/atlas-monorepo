import { button, element, get, select, submit } from "./dom.ts";
import { clear, sameLink, type Action, type Conditions, type Frame, type Link, type Profile } from "../model.ts";
import { cut, time } from "./network.ts";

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

type Act = (action: Action) => Promise<boolean>;

export function cutButton(id: "quick" | "cut", frame: Frame, link: Link, act: Act) {
  const lost = cut(frame, link), toggle = button(id);
  toggle.textContent = lost ? "Restore" : "Cut";
  toggle.className = lost ? "primary" : "danger";
  toggle.onclick = () => act({ kind: lost ? "restore" : "cut", link });
  return lost;
}

export function linkEditor(act: Act) {
  const preset = select("#preset");
  const advanced = get<HTMLDetailsElement>("#advanced");
  const conditions = get("#conditions");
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

  submit("profile", async () => {
    const profile = { link, up: { ...clear }, down: { ...clear } };
    for (const { direction, key, input } of inputs) profile[direction][key] = input.valueAsNumber;
    const submitted = Array.from(dirty, control => ({ control, value: control.value }));
    if (!await act({ kind: "profile", profile }) || link !== profile.link) return;
    for (const { control, value } of submitted) {
      if (control.value === value) dirty.delete(control);
    }
  });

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
    const lost = cutButton("cut", frame, link, act);
    get("#configured").textContent = presetLabel + (lost ? " · Cut" : "");
    get("#up").textContent = "↑ " + up;
    get("#down").textContent = "↓ " + down;
    const last = frame.handoffs.find(entry => sameLink(entry.link, target))?.receipt;
    const handoff = get("#handoff");
    handoff.textContent = last
      ? "Gateway received " + time(last.receivedAt) + " · Forwarded " + time(last.forwardedAt) + " UTC"
      : "";
    const sample = frame.measurements.find(m => sameLink(m.link, link));
    get("#interval").textContent = "Measured" + (sample ? " · Last " + sample.intervalMs / 1000 + " s" : "");
    const traffic = get("#traffic");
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

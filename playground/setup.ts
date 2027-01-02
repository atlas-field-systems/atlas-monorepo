import { z } from "zod";
import { action, name, sameLink, setup, type Action, type Setup } from "@atlas-field-systems/simulation/asset";

export { setup };
export const parseSetup = (value: unknown) => setup.parse(value);
export const request = z.object({ actor: name, run: name, action });

export function editedSetup(current: Setup, input: Action): Setup {
  switch (input.kind) {
    case "load":
      return input.setup;
    case "addGateway":
      return parseSetup({ ...current, gateways: [...current.gateways, input.gateway] });
    case "addRover":
      return parseSetup({ ...current, rovers: [...current.rovers, input.rover] });
    case "join":
      return parseSetup({ ...current, people: [...current.people, input.name] });
    case "leave":
      return { ...current, people: current.people.filter((p) => p !== input.name) };
    case "profile":
      return parseSetup({
        ...current,
        profiles: [...current.profiles.filter((p) => !sameLink(p.link, input.profile.link)), input.profile],
      });
    case "mode":
    case "connect": {
      const update = input.kind === "mode" ? { mode: input.mode } : { staged: false };
      return { ...current, rovers: current.rovers.map(r => r.key === input.rover ? { ...r, ...update } : r) };
    }
    default:
      return current;
  }
}

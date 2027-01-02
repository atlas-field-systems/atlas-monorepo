// What an Asset can be told to do. Its details, Find and the map offer the same actions.
import { useTasks, type Asset } from "./core";
import { commandName } from "./format";
import type { Point } from "./geo";
import { pauseOf } from "./state";
import { useUi } from "./ui";
import { ask, unfinished } from "./work";

type Action = { text: string; pressed?: boolean; waiting?: boolean; /** The Asset says it cannot do this right now. */ off?: boolean; run: () => void };

export function actionsFor(asset: Asset, at?: Point): Action[] {
  const { picking } = useUi.getState();
  const { commands, settings } = asset.description;
  const offered = at ? commands.filter(c => c === "move-to") : commands;
  const actions = offered.map((command): Action => ({
    text: at ? `Move ${asset.name} here` : command === "move-to" && picking ? "Pick a point" : commandName[command],
    pressed: command === "move-to" && picking === asset.id,
    off: !asset.availability.includes(command),
    run() {
      if (command === "move-to") {
        if (at) return useUi.setState({ draft: { assetId: asset.id, ...at }, picking: undefined, tool: undefined });
        const { screen, go } = useUi.getState();
        const pick = () => useUi.setState({ picking: picking ? undefined : asset.id, draft: undefined, tool: undefined });
        if (screen === "asset") pick();
        else go("map", undefined, pick);
      }
      else if (command === "land") useUi.setState({ landing: asset.id, open: true });
      else void ask({ type: "command", assetId: asset.id, action: { command } });
    },
  }));
  if (!at && settings.includes("pause")) {
    const { reported, wanted, pending } = pauseOf(asset);
    actions.push({
      text: pending ? "Awaiting Asset" : reported ? "Resume" : "Pause", pressed: reported === true, waiting: !!pending,
      run: () => void ask({ type: "setting", assetId: asset.id, setting: { setting: "pause", value: !wanted } }),
    });
  }
  return actions;
}

/** What sending one more Task means for the ones an Asset already has. */
export function useQueue(asset: Asset) {
  const count = useTasks(asset.id).filter(unfinished).length;
  const { reported, pending } = pauseOf(asset);
  const replace = reported || pending ? "Replace queue" : "Do it now";
  const pause = pending ? `${pending}.` : reported && `${asset.name} is paused.`;
  const note = [count && `${replace} cancels ${count === 1 ? "1 Task" : count + " Tasks"}.`, pause].filter(Boolean).join(" ");
  return { count, replace, note };
}

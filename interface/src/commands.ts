// What an Asset can be told to do. Its details and Find offer the same actions.
import type { Asset, Task } from "./core";
import { commandName } from "./format";
import { useUi } from "./ui";
import { appliedPause, ask } from "./work";

export type Action = { text: string; pressed?: boolean; waiting?: boolean; /** The Asset says it cannot do this right now. */ off?: boolean; run(): void };

export function actionsFor(asset: Asset): Action[] {
  const { picking } = useUi.getState();
  const { commands, settings } = asset.description;
  const actions = commands.map((command): Action => ({
    text: command === "move-to" && picking ? "Pick a point" : commandName[command],
    pressed: command === "move-to" && picking === asset.id,
    off: !(asset.availability as string[]).includes(command),
    run() {
      if (command === "move-to") {
        const { screen, go } = useUi.getState();
        const pick = () => useUi.setState({ picking: picking ? undefined : asset.id, draft: undefined });
        if (screen === "asset") pick();
        else go("map", undefined, pick);
      }
      else if (command === "land") useUi.setState({ landing: asset.id, open: true });
      else void ask({ type: "command", assetId: asset.id, action: { command } });
    },
  }));
  if (settings.includes("pause")) {
    const paused = appliedPause(asset);
    const wanted = asset.requestedSettings.pause ?? paused;
    const waiting = wanted !== paused;
    actions.push({
      text: waiting ? "Awaiting Asset" : paused ? "Resume" : "Pause", pressed: wanted, waiting,
      run: () => void ask({ type: "setting", assetId: asset.id, setting: { setting: "pause", value: !wanted } }),
    });
  }
  return actions;
}

/** What sending one more Task means for the ones an Asset already has. */
export function queueFor(asset: Asset, tasks: Task[]) {
  const count = tasks.filter(t => t.assetId === asset.id && ["pending", "queued", "running"].includes(t.execution.state)).length;
  const paused = asset.requestedSettings.pause ?? appliedPause(asset);
  const replace = paused ? "Replace queue" : "Do it now";
  const note = [count && `${replace} cancels ${count === 1 ? "1 Task" : count + " Tasks"}.`, paused && `${asset.name} is paused and starts on Resume.`].filter(Boolean).join(" ");
  return { count, replace, note };
}

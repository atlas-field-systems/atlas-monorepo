// Advance the normal one-second drive interval only when the desks are ready.
import { mock } from "node:test";
mock.timers.enable({ apis: ["setInterval"] });
process.stdin.on("data", data => { if (data.toString() === "step") mock.timers.tick(1000); });

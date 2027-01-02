import { frame, receipt, type Playground } from "./model.ts";

export function attach(url: string, actor: string): Playground {
  return {
    async *watch() {
      const res = await fetch(new URL("/events", url));
      if (!res.ok || !res.body) throw Error("Could not subscribe to Playground");
      let pending = "";
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        pending += chunk;
        const events = pending.split("\n\n");
        pending = events.pop()!;
        for (const event of events) yield frame.parse(JSON.parse(event.slice("data: ".length)));
      }
    },
    async act(run, action) {
      const res = await fetch(new URL("/actions", url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actor, run, action }),
      });
      if (!res.ok) throw Error(await res.text());
      return receipt.parse(await res.json());
    },
  };
}

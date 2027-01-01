// Loaded only in the simulated field's Gateway. Observe the operational view
// delivered by Core, separately from IP receipts and forwarding logs.
globalThis.WebSocket = class extends WebSocket {
  constructor(...args) {
    super(...args);
    let run;
    this.addEventListener("message", ({ data }) => {
      const frame = JSON.parse(data);
      if (frame.type === "snapshot") run = frame.run;
      if (!frame.records) return;
      const { assets, tasks } = frame.records;
      console.log(JSON.stringify({ event: "picture", run, records: { assets, tasks } }));
    });
  }
};

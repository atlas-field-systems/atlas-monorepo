// Read the decrypted bytes at the receiving socket at both ends of the IP Fieldlink.
import { TLSSocket } from "node:tls";
import { StringDecoder } from "node:string_decoder";

const emit = TLSSocket.prototype.emit;
const streams = new WeakMap();
let holdReceipts = false;
TLSSocket.prototype.emit = function (event, ...args) {
  if (event === "data" && this.getCipher()?.name.includes("PSK")) {
    let stream = streams.get(this);
    if (!stream) {
      stream = { decoder: new StringDecoder(), tail: "" };
      streams.set(this, stream);
      if (!this.server) {
        const control = data => {
          switch (data.toString().trim()) {
            case "clear commands": this.write(JSON.stringify({ availableCommands: [] }) + "\n"); break;
            case "disconnect": this.end(); break;
            case "hold receipts":
              holdReceipts = true;
              console.log(JSON.stringify({ event: "armed" }));
              break;
            case "hold":
              stream.held = [];
              console.log(JSON.stringify({ event: "holding" }));
              break;
            case "release":
            case "release without receipts":
              holdReceipts = data.toString() === "release without receipts";
              for (const chunk of stream.held) emit.call(this, "data", chunk);
              delete stream.held;
              break;
          }
        };
        process.stdin.on("data", control);
        this.once("close", () => process.stdin.off("data", control));
      }
    }
    const lines = (stream.tail + stream.decoder.write(args[0])).split("\n");
    stream.tail = lines.pop();
    for (const line of lines) {
      const to = this.server ? "gateway" : "rover";
      const frame = JSON.parse(line);
      if (frame.chunk) frame.chunk = frame.chunk.length;
      if (holdReceipts && frame.received) stream.held ??= [];
      console.log(JSON.stringify({ event: "wire", at: new Date().toISOString(), to, frame }));
    }
    if (stream.held) {
      stream.held.push(args[0]);
      return true;
    }
  }
  return emit.call(this, event, ...args);
};

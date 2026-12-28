// Read the decrypted bytes at the receiving socket at both ends of the IP Fieldlink.
import { TLSSocket } from "node:tls";
import { StringDecoder } from "node:string_decoder";

const emit = TLSSocket.prototype.emit;
const streams = new WeakMap();
TLSSocket.prototype.emit = function (event, ...args) {
  if (event === "data" && this.getCipher()?.name.includes("PSK")) {
    let stream = streams.get(this);
    if (!stream) {
      stream = { decoder: new StringDecoder(), tail: "" };
      streams.set(this, stream);
      if (!this.server) {
        const control = data => {
          switch (data.toString()) {
            case "disconnect": this.end(); break;
            case "hold":
              stream.held = [];
              console.log(JSON.stringify({ event: "holding" }));
              break;
            case "release":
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
      console.log(JSON.stringify({ event: "wire", at: new Date().toISOString(), to, frame: JSON.parse(line) }));
    }
    if (stream.held) {
      stream.held.push(args[0]);
      return true;
    }
  }
  return emit.call(this, event, ...args);
};

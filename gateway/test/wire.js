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
      if (!this.server) process.stdin.once("data", data => {
        if (data.toString() === "disconnect") this.end();
      });
    }
    const lines = (stream.tail + stream.decoder.write(args[0])).split("\n");
    stream.tail = lines.pop();
    for (const line of lines) {
      const to = this.server ? "gateway" : "rover";
      console.log(JSON.stringify({ event: "wire", to, frame: JSON.parse(line) }));
    }
  }
  return emit.call(this, event, ...args);
};

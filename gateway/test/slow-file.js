// Add a delay to each file chunk. Cut the first connection in mid-transfer.
import { TLSSocket } from "node:tls";
const emit = TLSSocket.prototype.emit;
let chunks = 0;
TLSSocket.prototype.emit = function (event, ...args) {
  if (event === "secureConnect") {
    const write = this.write.bind(this);
    this.write = (data, ...rest) => {
      if (!data.startsWith('{"chunk":')) return write(data, ...rest);
      if (++chunks === 5) this.destroy();
      else setTimeout(() => { if (this.writable) write(data, ...rest); }, 24);
      return true;
    };
  }
  return emit.call(this, event, ...args);
};

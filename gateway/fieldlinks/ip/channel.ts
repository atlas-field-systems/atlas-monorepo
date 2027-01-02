import * as z from "zod/mini";
import { createInterface } from "node:readline";
import type { TLSSocket } from "node:tls";

const frame = z.looseObject({});

// Both peers expect traffic even when Scout has stopped moving.
export function channel(socket: TLSSocket) {
  const input = createInterface({ input: socket });
  const send = (frame: unknown) => {
    if (socket.writable) socket.write(JSON.stringify(frame) + "\n");
  };
  const silence = setTimeout(() => socket.destroy(), 5000);
  const pulse = setTimeout(() => {
    send({ heartbeat: true });
    pulse.refresh();
  }, 1000);
  socket.on("data", () => silence.refresh());
  socket.on("error", () => socket.destroy());
  input.on("error", () => socket.destroy());
  socket.on("close", () => {
    clearTimeout(pulse);
    clearTimeout(silence);
    input.close();
  });
  async function* messages() {
    try {
      for await (const line of input) {
        const message = frame.parse(JSON.parse(line));
        if (!message.heartbeat) yield message;
      }
    } catch (error) {
      // A socket reset ends this connection just like a clean close.
      if (error !== socket.errored) throw error;
    }
  }
  return { send, messages: messages(), close: () => { socket.destroy(); } };
}

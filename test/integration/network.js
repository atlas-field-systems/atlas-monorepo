// The IP Fieldlink shares one well-known multicast address and port, even on
// loopback. Move just those socket endpoints into this test's private group.
// Loaded only in the Gateway and Asset children, before IP starts.
import { Socket } from "node:dgram";

const { bind, addMembership, send } = Socket.prototype;
const group = process.env.TEST_GROUP;
let port = Number(process.env.TEST_PORT);
Socket.prototype.bind = function (number, ...rest) {
  if (number !== 42310) return bind.call(this, number, ...rest);
  this.once("listening", () => {
    port = this.address().port;
    console.log(JSON.stringify({ event: "discovery", port }));
  });
  return bind.call(this, port, group);
};
Socket.prototype.addMembership = function (_, address) {
  return addMembership.call(this, group, address);
};
Socket.prototype.send = function (message, number, address) {
  if (address === "239.255.42.31") return send.call(this, message, port, group);
  return send.call(this, message, number, address);
};

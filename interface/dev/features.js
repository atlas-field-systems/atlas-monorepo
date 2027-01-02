// Draws the shared Geo features for a fresh Run, the way an operator would, through the real Core.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect } from "@atlas-field-systems/client";

const roads = JSON.parse(readFileSync(new URL("roads.json", import.meta.url), "utf8"));
const flip = points => points.map(([latitude, longitude]) => [longitude, latitude]);
const area = points => ({ type: "Polygon", coordinates: [flip([...points, points[0]])] });
const features = [
  { label: "Search area", colour: "blue", note: "Gorge floor between the two summits.", geometry: area([[35.9132, -81.8985], [35.9142, -81.8905], [35.9035, -81.8868], [35.8935, -81.8885], [35.8925, -81.8995], [35.9015, -81.9005]]) },
  { label: "No landing", colour: "red", note: "Climbers on the cliffs.", geometry: area([[35.8835, -81.8875], [35.8835, -81.8835], [35.8765, -81.8825], [35.8762, -81.8868]]) },
  { label: "Landing zone", colour: "green", note: "Clear ground east of the summit.", geometry: { type: "Point", coordinates: [-81.8768, 35.8885] } },
  { label: "Rim patrol", colour: "yellow", note: "Scout's usual route.", geometry: { type: "LineString", coordinates: flip(roads.rim.slice(20, 100)) } },
  { label: "Staging", colour: "orange", note: "Fuel and spare batteries.", geometry: { type: "Point", coordinates: [-81.9119, 35.8881] } },
];
const desk = await connect(process.argv[2], { kind: "interface", name: "Planning desk", deviceId: randomUUID() });
for (const feature of features) {
  const reply = await desk.request({ type: "createFeature", requestId: randomUUID(), feature });
  if (reply.type !== "accepted") console.error("Geo feature", feature.label, reply);
}
const levels = Array.from({ length: 40 }, (_, i) => `${String(8 + Math.floor(i / 12)).padStart(2, "0")}:${String((i % 12) * 5).padStart(2, "0")},${98 - i},${(25.2 - i * 0.06).toFixed(2)}`);
for (const [name, note, text] of [
  ["radio-check.txt", undefined, "North and Ridge both clear on channel 4.\nDrover drops out behind Table Rock.\n"],
  ["scout-battery.csv", "Scout's last patrol", ["time,percent,volts", ...levels].join("\n")],
]) {
  const reply = await desk.upload({ requestId: randomUUID(), name, ...(note && { note }) }, new TextEncoder().encode(text));
  if (reply.type !== "accepted") console.error("File", name, reply);
}
// The ground around the fleet stays on this machine, so the map also works without internet.
if (!desk.picture().area) {
  const reply = await desk.request({ type: "selectArea", requestId: randomUUID(), outline: { west: -81.9, east: -81.88, south: 35.885, north: 35.9 } });
  if (reply.type !== "accepted") console.error("Offline area", reply);
}
// Drover gets a list of stops before it goes quiet. After that, its queue shows what a change looks like that no one has confirmed.
const drover = await new Promise(resolve => desk.watchPicture(() => { const found = desk.picture().assets.find(a => a.name === "Drover"); if (found) resolve(found.id); }));
for (const [latitude, longitude] of [roads.tableRock[70], [35.8868, -81.8702], [35.8905, -81.8648], [35.8846, -81.8569]]) {
  const reply = await desk.request({ type: "command", requestId: randomUUID(), assetId: drover, action: { command: "move-to", position: { latitude, longitude } } });
  if (reply.type !== "accepted") console.error("Drover", reply);
}
desk.close();

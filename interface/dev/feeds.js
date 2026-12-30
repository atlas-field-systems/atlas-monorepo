// Two development Plugins that share Observations from outside the fleet, through the real Core.
import { randomUUID } from "node:crypto";
import { connect } from "@atlas-field-systems/client";

const plugin = name => connect(process.argv[2], { kind: "plugin", name, installationId: "dev-" + name });
async function observe(feed, sighting) {
  if (feed.status() !== "live") return;
  const measurement = { report: "observation", sourceId: feed.session.id, thread: 1, observedAt: new Date().toISOString(), ...sighting };
  const reply = await feed.request({ type: "observe", requestId: randomUUID(), reportId: randomUUID(), measurement });
  if (reply.type !== "accepted") console.error("Observation", feed.session.id, reply);
}

const adsb = await plugin("ADS-B feed");
setInterval(() => {
  const speed = 62, radius = 4300, turn = (Date.now() / 1000) * speed / radius, climb = Date.now() / 60_000;
  void observe(adsb, {
    sensor: "rf", classification: { kind: "aircraft", affiliation: "neutral" }, note: "Cessna 172, sightseeing flight",
    velocity: { north: Number((-Math.sin(turn) * speed).toFixed(1)), east: Number((Math.cos(turn) * speed).toFixed(1)), up: Number((Math.cos(climb) * 2).toFixed(1)) },
    location: {
      form: "point", uncertainty: { latitudeError: 12, longitudeError: 12, altitudeError: 8 },
      position: { latitude: 35.9 + (Math.cos(turn) * radius) / 111_320, longitude: -81.885 + (Math.sin(turn) * radius) / 90_170, altitude: Math.round(2350 + Math.sin(climb) * 120) },
    },
  });
}, 2000);

const people = await plugin("Field reports");
const kayaks = () => observe(people, {
  sensor: "human", classification: { kind: "vessel", affiliation: "friendly" }, note: "Two kayaks with the search team",
  location: { form: "point", position: { latitude: 35.9006, longitude: -81.898 }, uncertainty: { latitudeError: 60, longitudeError: 35 } },
});
void kayaks();
setInterval(kayaks, 600_000);

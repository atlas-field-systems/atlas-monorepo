// The development fleet. Every vehicle joins the real Gateway over the IP Fieldlink and drives at real speed.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join as path } from "node:path";
import { join } from "../../gateway/dist/fieldlinks/ip/asset.js";
import { openMaps } from "../../core/dist/maps/index.js";

const [, , files, mapData, only] = process.argv;
const { heightAt } = openMaps(mapData); // The simulated ground, read from the same terrain tiles as Core.
const roads = JSON.parse(readFileSync(new URL("roads.json", import.meta.url), "utf8"));
const now = () => new Date().toISOString();

const M = 111_320;
const east = lat => M * Math.cos((lat * Math.PI) / 180);
const offset = ([lat, lon], n, e) => [lat + n / M, lon + e / east(lat)];
const span = (a, b) => [(b[0] - a[0]) * M, (b[1] - a[1]) * east(a[0])];
const metres = (a, b) => Math.hypot(...span(a, b));
const bearing = (a, b) => {
  const [n, e] = span(a, b);
  return ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360;
};
const round = (value, digits) => Number(value.toFixed(digits)) || 0;

function circle(center, radius, points = 72) {
  return Array.from({ length: points + 1 }, (_, i) => {
    const turn = (i / points) * 2 * Math.PI;
    return offset(center, Math.cos(turn) * radius, Math.sin(turn) * radius);
  });
}

function oval(center, length, width, axis) {
  const turn = (axis * Math.PI) / 180;
  return circle([0, 0], 1).map(([n, e]) => {
    const along = n * M * length, across = e * M * width;
    return offset(center, along * Math.cos(turn) - across * Math.sin(turn), along * Math.sin(turn) + across * Math.cos(turn));
  });
}

// Walks a road there and back, or a loop round and round.
function route(points, loop, start = 0) {
  let index = start, step = 1;
  return {
    get target() { return points[index]; },
    next() {
      if (index + step < 0 || index + step >= points.length) {
        if (loop) index = -1;
        else step = -step;
      }
      index += step;
    },
    rejoin(position) {
      index = points.reduce((best, p, i) => metres(position, p) < metres(position, points[best]) ? i : best, 0);
    },
  };
}

async function vehicle({ name, description, own, home, speed = 0, altitude, charge, drain = 0, camera, sight }) {
  const airborne = altitude !== undefined;
  const commands = description.commands;
  let flying = airborne;
  const available = () => description.type === "quadcopter"
    ? commands.filter(c => flying ? c !== "takeoff" : c === "takeoff")
    : commands;
  const link = await join(path(files, name + ".rover"), { name, description, availableCommands: available() }, () => reset());

  let position = home;
  let height = altitude, floor, heading = 0, moving = false;
  let tasks = [], running, startAt = 0, resumeAt = 0, paused, away = false;
  let battery = charge;
  const finished = new Set();
  const sent = {};

  function reset() {
    tasks = [];
    running = undefined;
    paused = undefined;
    finished.clear();
    for (const key in sent) delete sent[key];
  }
  const report = fields => link.report({ reportId: randomUUID(), ...fields });
  const measure = measurement => report({ measurement: { measuredAt: now(), ...measurement } });
  const confirm = () => report({ queue: { effectiveAt: now(), taskIds: tasks.map(t => t.id) } });

  function update(taskId, state, reason) {
    report({ update: { taskId, state, eventTime: now(), ...(reason && { reason }) } });
    if (state === "running") return;
    finished.add(taskId);
    if (running?.id === taskId) running = undefined;
    tasks = tasks.filter(t => t.id !== taskId);
    resumeAt = Date.now() + 90_000;
    startAt = Date.now() + 2_000;
  }

  function toward(target, seconds, pace = speed) {
    let left = pace * seconds;
    const gap = metres(position, target);
    if (gap > 0.5) heading = bearing(position, target);
    moving = true;
    if (gap <= left) {
      position = target;
      return true;
    }
    const [n, e] = span(position, target);
    position = offset(position, (n / gap) * left, (e / gap) * left);
    return false;
  }
  function climb(target, seconds) {
    if (target === undefined || height === undefined) return true;
    const step = Math.sign(target - height) * Math.min(6 * seconds, Math.abs(target - height));
    height += step;
    return Math.abs(target - height) < 0.5;
  }

  function work(seconds) {
    const { id, action } = tasks[0];
    if (!running) {
      if (Date.now() < startAt) return;
      running = tasks[0];
      away = true;
      floor = undefined;
      if (action.command === "land") void heightAt({ latitude: position[0], longitude: position[1] }).then(ground => { floor = ground; });
      update(id, "running");
    }
    if (action.command === "move-to") {
      if (!airborne && action.position.altitude !== undefined) return finish("failed", "Ground rover cannot set altitude");
      const there = toward([action.position.latitude, action.position.longitude], seconds);
      const level = climb(action.position.altitude, seconds);
      if (there && level) finish("done");
    } else if (action.command === "return-home") {
      if (toward(home, seconds)) finish("done");
    } else if (action.command === "land") {
      if (floor !== undefined && climb(floor, seconds)) { flying = false; link.availability(available()); finish("done"); }
    } else if (action.command === "takeoff") {
      if (climb(action.altitude ?? altitude, seconds)) { flying = true; link.availability(available()); finish("done"); }
    }
    function finish(state, reason) {
      update(id, state, reason);
      confirm();
    }
  }

  function patrol(seconds) {
    if (!own || !flying && airborne || Date.now() < resumeAt) return;
    if (away) {
      own.rejoin(position);
      away = false;
    }
    let left = seconds;
    while (left > 0) {
      const before = metres(position, own.target);
      if (!toward(own.target, left)) break;
      left -= before / speed;
      own.next();
    }
    climb(altitude, seconds);
  }

  let last = Date.now();
  function tick() {
    const seconds = (Date.now() - last) / 1000;
    last = Date.now();
    moving = false;
    if (!paused) tasks.length ? work(seconds) : patrol(seconds);
    const due = (key, every) => Date.now() - (sent[key] ?? 0) >= every - 50 && (sent[key] = Date.now());
    if (due("position", moving ? 1000 : 10_000)) {
      measure({
        report: "position",
        position: { latitude: round(position[0], 7), longitude: round(position[1], 7), ...(airborne && { altitude: round(height, 1) }) },
        ...(own && { heading: round(heading, 1) % 360 }),
      });
    }
    if (battery !== undefined) {
      battery -= drain * seconds * (moving ? 1 : 0.2);
      if (battery < 18) battery = 100;
      if (due("battery", 15_000)) measure({ report: "battery", percentage: Math.round(battery) });
    }
    if (camera && due("camera", 2000)) {
      measure({ report: "camera", ...camera({ position, heading, height }) });
    }
    for (const sighting of sight?.({ position, height, due }) ?? []) report({ measurement: { report: "observation", sourceId: link.assignment.assetId, observedAt: now(), ...sighting } });
  }

  let timer;
  for await (const { cancellations, tasks: wanted, requestedSettings } of link.work) {
    for (const id of cancellations) if (!finished.has(id)) update(id, "cancelled");
    const fresh = wanted.filter(t => t.id !== running?.id && !finished.has(t.id));
    if (!tasks.length && fresh.length) startAt = Date.now() + 2_500;
    tasks = running ? [running, ...fresh] : fresh;
    confirm();
    if (requestedSettings.pause !== undefined && requestedSettings.pause !== paused) {
      paused = requestedSettings.pause;
      measure({ report: "setting", setting: "pause", value: paused });
    }
    timer ??= setInterval(tick, 1000);
  }
}

const at = ([latitude, longitude], altitude) => ({ latitude: round(latitude, 7), longitude: round(longitude, 7), ...(altitude !== undefined && { altitude: round(altitude, 1) }) });
const jitter = by => (Math.random() - 0.5) * by;
const velocity = (from, to, seconds) => { const [n, e] = span(from, to); return { east: round(e / seconds, 1), north: round(n / seconds, 1) }; };

// A small drone nobody on the team is flying. Radar sees it and the microphones hear it.
const drone = (time = Date.now()) => {
  const turn = (time / 1000) * 14 / 650;
  return offset([35.888, -81.856], Math.cos(turn) * 650, Math.sin(turn) * 650);
};
const sentry = [35.8965, -81.87], listener = [35.9105, -81.876];
const overlook = [35.903831, -81.904757], spotter = [35.909224, -81.912036];
const mast = async point => (await heightAt({ latitude: point[0], longitude: point[1] })) + 4;
const [spotterEyes, sentryEyes, listenerEyes] = await Promise.all([spotter, sentry, listener].map(mast));
const tableRock = [35.89096, -81.882886];
const trailhead = roads.tableRock.at(-1);
const rover = { type: "rover", reports: ["position", "battery", "setting"], commands: ["move-to", "return-home"], settings: ["pause"], limits: {} };
const sightVehicle = route(roads.tableRock, false, 70);
let seen = roads.tableRock[70];

const fleet = {
  Scout: { description: rover, own: route(roads.rim, false, 40), home: roads.rim[40], speed: 7, charge: 91, drain: 1 / 160 },
  Mule: {
    description: { ...rover, reports: [...rover.reports, "observation"] }, home: trailhead, speed: 5, charge: 100, drain: 1 / 400,
    sight: ({ position, due }) => metres(position, trailhead) < 80 && due("tree", 30_000) ? [{
      thread: 1, sensor: "lidar", classification: { kind: "other", affiliation: "neutral" }, confidence: 0.97, note: "Fallen tree across the trail",
      location: { form: "point", position: at(offset(trailhead, 190, -690)), uncertainty: { latitudeError: 1, longitudeError: 1 } },
    }] : [],
  },
  Pilot: {
    description: {
      type: "quadcopter", reports: ["position", "battery", "camera", "setting", "observation"], commands: ["move-to", "takeoff", "return-home", "land"],
      settings: ["pause"], limits: { maxAltitude: 1900 },
    },
    own: route(circle(tableRock, 520), true), home: trailhead, speed: 11, altitude: 1390, charge: 68, drain: 1 / 45,
    // Sees the same pickup as Lookout whenever it is within reach, a little off to one side.
    sight({ position, due }) {
      const found = [];
      if (metres(position, seen) < 6000 && due("vehicle", 5000)) found.push({
        thread: 1, sensor: "camera", classification: { kind: "vehicle", affiliation: "unknown" }, confidence: 0.71,
        location: { form: "point", position: { latitude: seen[0] + 1e-4, longitude: seen[1] - 1e-4 }, uncertainty: { latitudeError: 22, longitudeError: 22 } },
      });
      if (due("bear", 12_000)) found.push({
        thread: 2, sensor: "thermal", classification: { kind: "animal", affiliation: "neutral" }, confidence: 0.88, note: "Black bear with two cubs",
        location: { form: "point", position: at(offset([35.8985, -81.8815], jitter(12), jitter(12))), uncertainty: { latitudeError: 9, longitudeError: 9 } },
      });
      return found;
    },
    camera: ({ position }) => ({ orientation: { bearing: round(bearing(position, tableRock), 1) % 360, elevation: -24 }, horizontalFov: 62, verticalFov: 40 }),
  },
  Osprey: {
    description: {
      type: "fixed-wing", reports: ["position", "battery", "camera", "setting", "observation"], commands: ["move-to", "return-home"],
      settings: ["pause"], limits: { maxAltitude: 3000 },
    },
    own: route(oval([35.912, -81.898], 3400, 1100, 12), true), home: [35.912, -81.898], speed: 24, altitude: 1780, charge: 54, drain: 1 / 200,
    sight: ({ due }) => [...due("smoke", 20_000) ? [{
      thread: 1, sensor: "thermal", classification: { kind: "other", affiliation: "unknown" }, confidence: 0.58, note: "Smoke above the trees",
      location: {
        form: "area", altitude: 1240, uncertainty: { altitudeError: 90, boundaryError: 25 },
        geometry: { type: "Polygon", coordinates: [[[-81.8925, 35.9225], [-81.8872, 35.9214], [-81.8851, 35.9241], [-81.8878, 35.9262], [-81.8921, 35.9254], [-81.8925, 35.9225]]] },
      },
    }] : [], ...due("person", 15_000) ? [{
      thread: 2, sensor: "camera", classification: { kind: "person", affiliation: "unknown" }, confidence: 0.52,
      location: { form: "point", position: at(offset([35.9134, -81.8864], jitter(30), jitter(30))), uncertainty: { latitudeError: 45, longitudeError: 45 } },
    }] : []],
    camera: ({ heading }) => ({ orientation: { bearing: round(heading, 1) % 360, elevation: -55 }, horizontalFov: 48, verticalFov: 32 }),
  },
  Lookout: {
    description: { type: "sensor", reports: ["position", "battery", "camera", "observation"], commands: [], settings: [], limits: {} },
    home: overlook, charge: 77, drain: 1 / 1000,
    camera: () => ({ orientation: { bearing: 112, elevation: -8 }, horizontalFov: 70, verticalFov: 24 }),
    sight: ({ due }) => {
      const found = [];
      if (due("vehicle", 4000)) {
        const before = seen;
        let left = 36;
        while (left > 0) {
          const gap = metres(seen, sightVehicle.target);
          if (gap > left) {
            const [n, e] = span(seen, sightVehicle.target);
            seen = offset(seen, (n / gap) * left, (e / gap) * left);
            break;
          }
          left -= gap;
          seen = sightVehicle.target;
          sightVehicle.next();
        }
        const [north, eastward] = span(before, seen);
        found.push({
          thread: 1, sensor: "camera", classification: { kind: "vehicle", affiliation: "unknown" }, confidence: 0.86,
          velocity: { east: round(eastward / 4, 1), north: round(north / 4, 1) }, note: "Light pickup on the Table Rock road",
          location: { form: "point", position: { latitude: seen[0], longitude: seen[1] }, uncertainty: { latitudeError: 14, longitudeError: 18 } },
        });
      }
      if (due("person", 20_000)) found.push({
        thread: 2, sensor: "thermal", classification: { kind: "person", affiliation: "unknown" }, confidence: 0.64,
        note: "Two people near the summit",
        location: { form: "point", position: { latitude: 35.91318 + Math.random() * 1e-4, longitude: -81.88622 + Math.random() * 1e-4 }, uncertainty: { latitudeError: 25, longitudeError: 30 } },
      });
      return found;
    },
  },
  // A long lens on the west rim, held on the far mountainside.
  Spotter: {
    description: { type: "sensor", reports: ["position", "battery", "camera", "observation"], commands: [], settings: [], limits: {} },
    home: spotter, charge: 88, drain: 1 / 1500,
    camera: () => ({ orientation: { bearing: 85.6, elevation: -6 }, horizontalFov: 6, verticalFov: 4 }),
    sight: ({ due }) => due("glint", 30_000) ? [{
      thread: 1, sensor: "camera", classification: { kind: "other" }, confidence: 0.35, note: "Glint on Hawksbill",
      location: { form: "bearing", origin: at(spotter, spotterEyes), bearing: 85.6, elevation: -6, maxRange: 5000, uncertainty: { bearingError: 2, elevationError: 2 } },
    }] : [],
  },
  Sentry: {
    description: { type: "sensor", reports: ["position", "battery", "observation"], commands: [], settings: [], limits: {} },
    home: sentry, charge: 96, drain: 1 / 2000,
    sight: ({ due }) => due("drone", 2000) ? [{
      thread: 1, sensor: "radar", classification: { kind: "aircraft", affiliation: "suspect" }, confidence: 0.82, note: "Small drone, no transponder",
      velocity: velocity(drone(Date.now() - 1000), drone(), 1),
      location: {
        form: "bearing-range", origin: at(sentry, sentryEyes), bearing: round(bearing(sentry, drone()), 1) % 360, distance: Math.round(metres(sentry, drone())),
        uncertainty: { bearingError: 1.5, distanceError: 40 },
      },
    }] : [],
  },
  Listener: {
    description: { type: "sensor", reports: ["position", "battery", "observation"], commands: [], settings: [], limits: {} },
    home: listener, charge: 83, drain: 1 / 1500,
    sight({ due }) {
      const found = [], origin = at(listener, listenerEyes);
      if (due("rotors", 5000)) found.push({
        thread: 1, sensor: "acoustic", classification: { kind: "aircraft", affiliation: "hostile" }, confidence: 0.61, note: "Rotor noise, direction only",
        location: { form: "bearing", origin, bearing: round(bearing(listener, drone()) + jitter(4) + 360, 1) % 360, maxRange: 3800, uncertainty: { bearingError: 7 } },
      });
      if (due("radio", 15_000)) found.push({
        thread: 2, sensor: "rf", classification: { kind: "person", affiliation: "suspect" }, confidence: 0.47, note: "Handheld radio, direction only",
        location: { form: "bearing", origin, bearing: round(313 + jitter(2), 1), maxRange: 4200, uncertainty: { bearingError: 3 } },
      });
      if (due("rumble", 30_000)) found.push({
        thread: 3, sensor: "other", classification: { kind: "vehicle" }, confidence: 0.4, note: "Ground vibration, distance only",
        location: { form: "range", origin, distance: Math.round(620 + jitter(40)), uncertainty: { distanceError: 55 } },
      });
      return found;
    },
  },
  // Drops off the air after four minutes, so the fleet always has one lost contact.
  Drover: { description: rover, own: route(roads.tableRock, false, 4), home: roads.tableRock[0], speed: 4, charge: 47, drain: 1 / 200 },
};

for (const [name, spec] of Object.entries(fleet)) if (only ? name === only : name !== "Drover") void vehicle({ name, ...spec });
if (only === "Drover") setTimeout(() => process.exit(), 240_000);

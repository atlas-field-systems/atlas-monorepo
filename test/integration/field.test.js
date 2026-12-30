import test from "node:test";
import { lab, expect, same } from "./lab.js";
import { browsers, fixes, map, panel, parity, place, reading, select, tab, visible } from "./parity.js";

const square = { type: "Polygon", coordinates: [[[-81.88, 35.9], [-81.879, 35.9], [-81.879, 35.901], [-81.88, 35.901], [-81.88, 35.9]]] };
const radarFix = {
  sensor: "radar", classification: { kind: "aircraft" },
  location: { form: "bearing-range", origin: { latitude: 35.9, longitude: -81.88 }, bearing: 180,
    distance: 500, uncertainty: { distanceError: 20, bearingError: 2 } },
};

async function inspectTrail(page, scout) {
  const trail = fixes(scout);
  await reading(page, "Position", place(trail.at(-1).position));
  await reading(page, "Battery", "84%");
  await page.locator(".timeline .speed").waitFor();
  // Pick the start in the timeline, center there, then find the rendered line
  // using the map's own hover tip. Clicking it pins that fix for inspection.
  await page.locator(".timeline .track").click({ position: { x: 2, y: 30 } });
  await reading(page, "Position", place(trail[0].position), true);
  await page.locator(".readings thead button").click();
  const canvas = await page.locator("canvas.maplibregl-canvas").boundingBox();
  const sidebar = await page.locator(".sidebar").boundingBox();
  const bottom = await page.locator(".timeline").boundingBox();
  const x = (sidebar.x + sidebar.width + canvas.width) / 2, y = (canvas.y + bottom.y) / 2;
  await page.getByText("Back to live").click();
  await expect("rendered trail at first fix", async () => {
    await page.mouse.move(x + 1, y);
    await page.mouse.move(x, y);
    return page.locator(".trail-tip:not([hidden])").count();
  }, 1);
  await page.mouse.click(x, y);
  await reading(page, "Position", place(trail[0].position), true);
}

test("An open trail gains late fixes while the map and the other screens stay live", async t => {
  const field = await lab(t);
  await field.startGateway();
  const first = await field.open();
  const { page, frames } = first;
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  await scout.do("battery", 84);
  await visible(tab(page, "Scout"), "84%");
  await map(page, "Scout");
  await reading(page, "Position", place(fixes(scout)[0].position));
  for (const step of [1, 3, 2]) await scout.do("drive", step);
  await expect("Chrome received the late report", () => frames.find(f => f.lateReport)?.lateReport.measurement, fixes(scout)[2]);
  await inspectTrail(page, scout);
  await scout.do("drive", 4);
  await reading(page, "Position", place(fixes(scout)[4].position));
  await reading(page, "Position", place(fixes(scout)[0].position), true);
  await page.getByText("Back to live").click();
  const late = await field.open(1);
  await map(late.page, "Scout");
  await inspectTrail(late.page, scout);
  await browsers(field.desk, first, late);
  for (const screen of [first, late]) {
    await screen.page.getByTitle("Open full screen").click();
    const trail = fixes(scout).map(m => m.position);
    const metres = trail.slice(1).reduce((sum, p, i) => sum + 111320 * Math.hypot(p.latitude - trail[i].latitude,
      (p.longitude - trail[i].longitude) * Math.cos(trail[i].latitude * Math.PI / 180)), 0);
    await reading(screen.page, "Travelled", Math.round(metres) + " m");
  }
  await Promise.all([page.getByTitle("Home").click(), scout.do("battery", 73)]);
  await visible(tab(page, "Scout"), "73%");
  await Promise.all([page.locator(".home-system a h2").click(), scout.do("drive", 5)]);
  await page.locator(".diagram .node").filter({ hasText: "Scout" }).click();
  await reading(page, "Position", place(fixes(scout)[5].position));
  await parity(field, scout);
  await field.restartCore();
  await parity(field, scout);
  await browsers(field.desk, first, late);
});

test("Camera ground area, radar thread, sensor capabilities and shared drawing", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const first = await field.open();
  const { page } = first;
  const [lens, radar, meter, mule] = await Promise.all(["Lens", "Radar", "Meter", "Mule"].map(field.asset));
  await Promise.all([lens, radar, meter, mule].map(a => a.do("position")));
  await meter.do("battery", 12);
  await lens.do("tilt", 12);
  await map(page, "Lens");
  await reading(page, "Camera", "090°, 12° up");
  await lens.do("tilt", -45);
  await reading(page, "Camera", "090°, 45° down");
  const back = () => page.locator(".back").click();
  await back();
  await select(page, "Meter");
  await reading(page, "Battery", "12%");
  same("sensor has no Commands", await page.locator(".commands button").count(), 0);
  await back();
  await select(page, "Mule");
  await visible(page.locator(".commands"), "Move");
  same("Mule has neither pause nor battery", await page.getByText(/^(Pause|Battery)$/).count(), 0);

  await radar.do("observe", radarFix);
  await expect("required fields only", () => desk.observation(radar.id, 1)?.measurement.classification, radarFix.classification);
  await radar.do("observe", { ...radarFix, thread: 1, classification: { kind: "aircraft", affiliation: "suspect" },
    velocity: { east: 3, north: 4 }, confidence: 0.81 });
  await lens.do("observe", { sensor: "camera", classification: { kind: "other" }, note: "Clearing",
    location: { form: "area", geometry: square, uncertainty: { boundaryError: 0 } } });
  const origin = { latitude: 35.9, longitude: -81.88, altitude: 200 };
  await lens.do("observe", { sensor: "camera", classification: { kind: "other" }, note: "Beacon",
    location: { form: "bearing", origin, bearing: 90, elevation: -45, maxRange: 500,
      uncertainty: { bearingError: 3, elevationError: 5 } } });
  const ring = () => desk.observation(lens.id, 2)?.region.outline.coordinates[0];
  await expect("terrain refines the wedge", () => ring()?.length, 15);
  same("area with zero margin", desk.observation(lens.id, 1).region.outline, square);
  const distances = ring().slice(0, -1).map(([lon, lat]) =>
    Math.round(111320 * Math.hypot(lat - origin.latitude, (lon - origin.longitude) * Math.cos(origin.latitude * Math.PI / 180))));
  same("100 m mast, ground between 50° and 40° below horizontal", [Math.min(...distances), Math.max(...distances)], [84, 119]);
  const feature = { label: "Camp", colour: "blue", note: "Meeting place", geometry: square };
  const { featureId } = await desk.request({ type: "createFeature", feature, requestId: "draw" });
  const late = await field.open(1);
  await late.page.locator(".home-map a").click();
  for (const { page } of [first, late]) {
    await panel(page, "Observations");
    await select(page, "Beacon");
    await reading(page, "Meets ground", "101 m away");
    await reading(page, "Ground area", "376 m²");
    await page.locator(".back").click();
    await select(page, "Clearing");
    await reading(page, "Edge", "± 0 m");
    await page.locator(".back").click();
    await select(page, "aircraft");
    await reading(page, "Reports", "2");
    await reading(page, "Confidence", "81%");
    await reading(page, "Speed", "5.0 m/s");
    await panel(page, "Geo features");
    await select(page, "Camp");
    await reading(page, "Note", "Meeting place");
  }
  await parity(field, lens, radar, meter, mule);
  await browsers(desk, first, late);
  const before = desk.picture();
  await field.restartCore();
  await parity(field, lens, radar, meter, mule);
  await browsers(desk, first, late);
  same("regions after restart", desk.picture().observations, before.observations);
  same("drawing history", (await desk.featureHistory(featureId))[0].feature, before.features[0]);
  same("drawing after restart", desk.feature(featureId).geometry, square);
});

import test from "node:test";
import { lab, expect, same } from "./lab.js";
import { browsers, button, clickButton, fixes, map, panel, parity, place, reading, select, tab, visible } from "./parity.js";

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
  await reading(page, "Speed", "Unknown");
  await visible(page.locator(".detail-head"), "Motion unknown");
  await scout.do("drive", 1);
  await scout.do("drive", 3);
  // A reconnect restores the trail but does not replay the live late-report event.
  // Wait for Chrome to show the gap from 1 to 3 before filling it with 2.
  await reading(page, "Position", place(fixes(scout).at(-1).position));
  await reading(page, "Speed", "27.9 m/s");
  await page.locator('.bar[data-status="live"]').waitFor();
  await scout.do("drive", 2);
  await expect("Chrome received the late report", () => frames.find(f => f.lateReport)?.lateReport.measurement, fixes(scout)[2]);
  await reading(page, "Speed", "29.5 m/s"); // From step 2 to 3, even though 2 arrived last.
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
    await reading(screen.page, "Speed", "33.7 m/s");
    await visible(screen.page.locator(".detail-head"), "Moving");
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
  await scout.do("position"); // Report the same coordinates at a later time.
  await reading(page, "Speed", "0.0 m/s");
  await visible(page.locator(".detail-head"), "Stopped");
  await parity(field, scout);
  await field.restartCore();
  await parity(field, scout);
  await browsers(field.desk, first, late);
});

test("Back to live stays under the pointer when the counter reaches a minute", async t => {
  const field = await lab(t);
  await field.startGateway();
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  await scout.do("drive", 1);
  const { page } = await field.open();
  await map(page, "Scout");
  const start = Date.parse(fixes(scout)[0].measuredAt);
  await page.clock.setFixedTime(start + 50000);
  await page.locator(".timeline .speed").waitFor();
  await page.locator(".timeline .track").click({ position: { x: 1, y: 30 } });
  const timeline = page.locator(".timeline");
  await visible(timeline, "50 s ago");
  const back = button(timeline, "Back to live");
  const box = await back.boundingBox();
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.clock.setFixedTime(start + 61000);
  await visible(timeline, "1 min 01 s ago");
  same("Back to live stays in place", await back.boundingBox(), box);
  await page.mouse.down();
  await page.mouse.up();
  await back.waitFor({ state: "hidden" });
});

test("Camera ground area, radar thread and sensor capabilities", async t => {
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
  }
  await parity(field, lens, radar, meter, mule);
  await browsers(desk, first, late);
  const before = desk.picture();
  await field.restartCore();
  await parity(field, lens, radar, meter, mule);
  await browsers(desk, first, late);
  same("regions after restart", desk.picture().observations, before.observations);
});

test("A drawing stays on its device until shared, and a measurement until the page closes", async t => {
  const field = await lab(t);
  const { desk } = field;
  const first = await field.open(), other = await field.open(1);
  const a = first.page, b = other.page;
  for (const page of [a, b]) {
    await page.locator(".home-map a").click();
    await panel(page, "Geo features");
  }
  const corner = number => a.getByLabel("Vertex " + number, { exact: true });
  async function draw(tool, ...points) {
    await clickButton(button(a.locator(".tools"), tool));
    const [first, ...rest] = points;
    // The map takes no click before its ground has loaded.
    await expect("first corner", async () => {
      await a.mouse.click(...first);
      return corner(1).count();
    }, 1);
    for (const [i, point] of rest.entries()) {
      await a.mouse.click(...point);
      await corner(i + 2).waitFor();
    }
    await a.keyboard.press("Enter");
  }
  const names = page => page.locator(".pane:first-child .tab b").allTextContents();
  const measured = () => a.locator(".size-chip b").allTextContents();
  const changes = async () => (await desk.activity()).filter(e => e.type.startsWith("feature")).map(e => e.type);

  await draw("Measure", [600, 300], [800, 300], [800, 360]);
  await expect("one measurement", async () => (await measured()).map(text => /^\d.* k?m$/.test(text)), [true]);
  await draw("Area", [600, 400], [800, 400], [800, 560], [600, 560]);
  await a.getByLabel("Name").fill("Camp");
  await a.getByLabel("Note").fill("Meeting place");
  await a.getByRole("radio", { name: "Green" }).click();
  await reading(a, "Seen by", "Only this device");
  // The distance written along a stretch is no shape to open.
  for (const x of [680, 690, 700, 710, 720]) {
    await a.mouse.click(x, 300);
    await expect("no details", () => a.locator('.slide[data-open="true"]').count(), 0);
  }

  await a.reload();
  await tab(a, "Camp").click();
  await corner(4).waitFor(); // The map has drawn everything it kept.
  same("measurement gone", await measured(), []);
  await expect("note kept", () => a.getByLabel("Note").inputValue(), "Meeting place");
  same("Core never heard of it", [desk.picture().features, await changes(), await names(b)], [undefined, [], []]);

  // A second tab has the same drawing open. What one changes, the other goes on from.
  const twin = await first.tab();
  await twin.locator(".home-map a").click();
  await tab(twin, "Camp").click();
  const spot = async (page, number) => {
    const { x, y } = await page.getByLabel("Vertex " + number, { exact: true }).boundingBox();
    return [Math.round(x), Math.round(y)];
  };
  await expect("same view", () => spot(twin, 1), await spot(a, 1));
  async function move(page, number, dx, dy) {
    const { x, y, width, height } = await page.getByLabel("Vertex " + number, { exact: true }).boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + dx, y + height / 2 + dy, { steps: 6 });
    await page.mouse.up();
  }
  await a.bringToFront();
  await move(a, 1, -60, -40);
  await expect("the twin follows", () => spot(twin, 1), await spot(a, 1));
  await twin.bringToFront();
  await move(twin, 3, 60, 40);
  await expect("both corners stay", () => spot(a, 3), await spot(twin, 3));
  same("first corner", await spot(a, 1), await spot(twin, 1));
  await a.bringToFront();

  // The answer to Share never comes.
  first.hold();
  await clickButton(button(a, "Share"));
  first.down();
  await visible(a.getByRole("status"), "Camp may already be shared. Check the list before sharing again.");
  first.up();
  await a.locator('.bar[data-status="live"]').waitFor();
  /** Reads the fields in the instant after the click, before Core can answer. */
  const locked = (page, name) => page.evaluate(async name => {
    [...document.querySelectorAll(".commands button")].find(button => button.textContent === name).click();
    await null;
    return [...document.querySelectorAll("input.title, .note-input, .colors button")].map(field => field.readOnly || field.disabled);
  }, name);
  const all = Array(8).fill(true);
  await expect("Share ready", () => button(a, "Share").isEnabled(), true);
  same("fields while sharing", await locked(a, "Share"), all);
  await expect("the twin closes it", () => twin.locator('.slide[data-open="true"], .rl-drawing-handle').count(), 0);
  await twin.close();
  await select(b, "Camp");
  await reading(b, "Note", "Meeting place");
  for (const page of [a, b]) await reading(page, "Seen by", "Everyone");
  const [camp] = desk.picture().features;
  same("shared as drawn", [camp.label, camp.colour, camp.note, camp.geometry.type, camp.geometry.coordinates[0].length],
    ["Camp", "green", "Meeting place", "Polygon", 5]);
  same("one drawing, not two", await names(a), ["Camp"]);

  // The other operator changes it.
  await clickButton(button(b, "Edit"));
  await b.getByLabel("Name").fill("Base camp");
  await move(b, 1, -60, -40);
  same("fields while saving", await locked(b, "Save"), all);
  for (const page of [a, b]) await visible(page.locator(".detail-head"), "Base camp");
  await expect("recorded edit", () => desk.feature(camp.id).label, "Base camp");
  const corners = ({ geometry }) => geometry.coordinates[0].slice(0, -1);
  same("only the first corner moved", corners(desk.feature(camp.id)).map((point, i) => String(point) === String(corners(camp)[i])), [false, true, true, true]);
  await browsers(desk, first, other);
  const { geometry } = desk.feature(camp.id);
  await field.restartCore();
  same("drawing after restart", desk.feature(camp.id).geometry, geometry);
  await browsers(desk, first, other);

  await clickButton(button(a, "Delete"));
  await clickButton(button(a.getByRole("alertdialog"), "Delete"));
  for (const page of [a, b]) await expect("gone for both", () => names(page), []);
  same("history", await changes(), ["featureCreated", "featureReplaced", "featureDeleted"]);
});

test("Scout's clock jumps ahead and recovers while the map is open", async t => {
  const field = await lab(t);
  await field.startGateway();
  const scout = await field.asset("Scout");
  const { page } = await field.open();
  await map(page, "Scout");
  const ahead = new Date(Date.now() + 365 * 86_400_000).toISOString();
  await scout.do("positionAt", ahead);
  await reading(page, "Position", "Clock ahead");

  await scout.do("drive", 1);
  const [recovered] = fixes(scout);
  await reading(page, "Position", place(recovered.position));
  const row = page.getByRole("row", { name: /^Position / });
  await row.getByText(/^[1-9]\d* (s|min)$/).waitFor();
  await page.clock.setFixedTime(new Date(Date.parse(recovered.measuredAt) - 1000));
  await visible(row, "Clock ahead");
});

function readingProblems(table, positionLines) {
  const problems = [];
  if (table.offsetWidth > table.parentElement.clientWidth) problems.push("Table wider than panel");
  for (const row of table.tBodies[0].rows) {
    const [label, value] = row.cells;
    const style = getComputedStyle(value);
    const height = value.offsetHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const lines = Math.round(height / parseFloat(style.lineHeight));
    const expected = label.textContent === "Position" ? positionLines : 1;
    if (lines !== expected) problems.push(`${label.textContent} took ${lines} lines, expected ${expected}`);
    for (const cell of row.cells) if (cell.scrollWidth > cell.clientWidth) problems.push(cell.textContent + " overflows");
  }
  return problems;
}

test("Wide readings and status changes keep their lines in Asset details", async t => {
  const field = await lab(t);
  await field.startGateway();
  const pilot = await field.asset("Pilot");
  const { page } = await field.open();
  const point = { latitude: -38.88888, longitude: -178.88888, altitude: 8888 };
  await pilot.do("position", point);
  await pilot.do("battery", 100);
  await map(page, "Pilot");
  await reading(page, "Position", place(point));
  await reading(page, "Above ground", "8,788 m");
  await reading(page, "Battery", "100%");
  await reading(page, "Pause", "Not reported");
  await page.evaluate(() => document.fonts.ready);

  const table = page.locator(".readings[data-then]");
  const check = async (label, positionLines = 1) => same(label, await table.evaluate(readingProblems, positionLines), []);
  const edge = page.getByRole("separator", { name: "Sidebar width" });
  async function resize(width) {
    const delta = width - Number(await edge.getAttribute("aria-valuenow"));
    for (let i = 0; i < Math.abs(delta); i += 20) await edge.press(delta < 0 ? "ArrowLeft" : "ArrowRight");
    same("sidebar width", await edge.getAttribute("aria-valuenow"), String(width));
  }

  await check("live");
  await page.clock.setFixedTime(new Date(Date.parse(fixes(pilot)[0].measuredAt) - 1000));
  const position = page.getByRole("row", { name: /^Position / });
  await visible(position, "Clock ahead");
  await check("clock warning");
  await resize(240);
  await check("narrow sidebar");

  await page.clock.setFixedTime(new Date());
  await page.locator(".timeline .track").click({ position: { x: 2, y: 30 } });
  await reading(page, "Position", place(point), true);
  await check("comparing coordinates", 2);
  await page.route("**/maps/height?*", route => route.fulfill({ status: 503 }));
  const next = { ...point, latitude: -38.89888 };
  await pilot.do("position", next);
  await reading(page, "Above ground", "Not reported");
  await check("missing terrain", 2);
  const positions = position.locator("td");
  same("latitude above longitude in both columns", await positions.allInnerTexts(),
    [next, point].map(p => place(p).replace(", ", ",\n")));
  await resize(400);
  await check("wide comparison");
  same("full positions side by side", await positions.allInnerTexts(), [place(next), place(point)]);
  await resize(240);

  await page.getByText("Back to live").click();
  await clickButton(button(page, "Return home"));
  await clickButton(button(page, "Cancel"));
  await visible(page.locator(".task"), "Cancel requested");
  const status = page.locator(".task .end");
  same("one line for cancellation", await status.evaluate(el => el.offsetHeight === parseFloat(getComputedStyle(el).lineHeight)), true);

  await clickButton(button(page, "Pause"));
  await page.locator(".back").click();
  async function checkSummary(row) {
    await visible(row, "Pause requested");
    await row.getByText(/m\/s$/).waitFor();
    await visible(row, "100%");
    same("summary fits", await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  }
  const summary = tab(page, "Pilot").locator(".tab-info");
  await checkSummary(summary);
  await page.getByTitle("Home").click();
  await checkSummary(summary);
  await page.locator(".home-system a h2").click();
  await checkSummary(page.locator(".diagram .node").filter({ hasText: "Pilot" }).locator(".node-info"));
});

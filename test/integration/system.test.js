import { scenario } from "../../simulator/evidence.js";
import { readdirSync, readFileSync } from "node:fs";
import { connect } from "@atlas-field-systems/client";
import { lab, expect, same } from "../../simulator/lab.js";
import { browsers, button, clickButton, map, order, panel, reading, visible } from "./parity.js";

const test = scenario("system");
test("A normal Run keeps the signed-in operator on the map through a reload", async t => {
  const field = await lab(t, { initialAdmin: { username: "admin", password: crypto.randomUUID() } });
  const username = "pat", password = crypto.randomUUID();
  const account = await field.desk.request({ type: "createAccount", requestId: "pat", username, password, role: "operator" });
  same("operator created", account.type, "accepted");
  const { page, frames } = await field.open();
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("wrong");
  await clickButton(button(page, "Sign in"));
  await page.getByRole("alert").waitFor();
  await page.getByLabel("Password").fill(password);
  await clickButton(button(page, "Sign in"));
  await page.getByRole("link", { name: "Map", exact: true }).click();
  const session = frames.find(f => f.type === "snapshot").session;
  same("Core identity", [session.username, session.role], [username, "operator"]);
  const { key } = await field.desk.send({ type: "createKey", kind: "gateway", label: "North" });
  const gateway = await connect(field.url, { kind: "gateway", name: "North", key });
  t.after(gateway.close);
  const { managementId } = await field.desk.send({ type: "manageGateway", gatewayId: gateway.session.id, action: { type: "restart", target: "gateway" } });
  const result = await gateway.send({ type: "managementResult", managementId, outcome: { status: "failed", reason: "Busy" } });
  same("Core recorded the failure", result.type, "accepted");
  await page.reload();
  await button(page, "Show all Assets").waitFor();
  same("same session after reload", frames.filter(f => f.type === "snapshot").map(f => f.session), [session, session]);
  await panel(page, "Activity");
  await visible(page.locator(".event-row"), "Run started");
  same("operator sees the failed restart", await page.locator('.event-row [data-tone="bad"]').allTextContents(), ["North restart failed"]);
});

test("Each role can use only what Core lets it do, and signs out for the next person", async t => {
  const field = await lab(t, { initialAdmin: { username: "admin", password: crypto.randomUUID() } });
  const password = crypto.randomUUID();
  for (const role of ["observer", "operator"])
    same(role + " created", (await field.desk.send({ type: "createAccount", username: role, password, role })).type, "accepted");
  const { key } = await field.desk.send({ type: "createKey", kind: "gateway", label: "North" });
  const gateway = await connect(field.url, { kind: "gateway", name: "North", key });
  t.after(gateway.close);
  field.observe("North", gateway);
  const description = { type: "rover", commands: ["move-to", "return-home"], reports: ["position"], settings: ["pause"], limits: {} };
  const { assetId } = await gateway.send({ type: "register", asset: { name: "Scout", description, availableCommands: ["move-to", "return-home"] } });
  await gateway.send({ type: "contact", assetId, status: "yes" });
  const { page, frames } = await field.open();
  const enabled = names => Promise.all(names.map(name => button(page, name).isEnabled()));
  async function signIn(role) {
    await page.getByLabel("Username").fill(role);
    await page.getByLabel("Password").fill(password);
    await clickButton(button(page, "Sign in"));
    await page.locator(".logo").click();
  }
  for (const [role, works] of [["observer", false], ["operator", true]]) {
    await signIn(role);
    await map(page, "Scout");
    same(role + " commands", await enabled(["Move", "Return home", "Pause"]), [works, works, works]);
    await page.locator(".logo").click();
    await page.getByRole("link", { name: "Files", exact: true }).click();
    same(role + " upload", await enabled(["Upload"]), [works]);
    await page.locator(".logo").click();
    await page.locator(".home-system h2").click();
    await reading(page, "User", role);
    same(role + " manages nobody", await button(page, "People and keys").count(), 0);
    same(role + " System controls", await enabled(["End Run", "Choose area", "Sign out"]), [false, false, true]);
    await visible(page.locator(".diagram"), "OpenFreeMap");
    same(role + " device list", await page.locator(".diagram").getByText("Devices", { exact: true }).count(), Number(works));
    same(role + " was refused nothing", frames.filter(f => f.type === "refused"), []);
    await clickButton(button(page, "Sign out"));
    await page.getByLabel("Username").waitFor();
  }
  await page.reload();
  await page.getByLabel("Username").waitFor();
});

test("An Admin adds people and keys, and taking either away ends its connection", async t => {
  const password = crypto.randomUUID(), fresh = crypto.randomUUID();
  const field = await lab(t, { initialAdmin: { username: "admin", password } });
  const [{ page }, other] = [await field.open(), await field.open(1)];
  async function signIn(page, username, password) {
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password").fill(password);
    await clickButton(button(page, "Sign in"));
    await page.locator(".logo").waitFor();
  }
  const sidebar = page.locator(".sidebar"), tab = name => sidebar.locator(".tab").filter({ hasText: name });
  async function people() {
    await page.locator(".home-system h2").click();
    await clickButton(button(page, "People and keys"));
  }
  await signIn(page, "admin", password);
  await people();
  await clickButton(button(page, "Add person"));
  await page.getByLabel("Username").fill("Pat");
  await page.getByLabel("Password").fill(password);
  await clickButton(button(page, "Observer"));
  await clickButton(button(page, "Add"));
  await visible(tab("pat"), "Signed out");
  await signIn(other.page, "pat", password);
  await tab("pat").filter({ hasNotText: "Signed out" }).click();
  await clickButton(button(page, "Operator"));
  await button(other.page, "Connect again").waitFor();
  await page.locator('[aria-label="Role"] [aria-pressed="true"]').filter({ hasText: "Operator" }).waitFor();
  await clickButton(button(page, "Delete"));
  await clickButton(button(page.getByRole("alertdialog"), "Delete"));
  await tab("admin").waitFor();
  same("pat is gone", await tab("pat").count(), 0);

  await clickButton(button(page, "New key"));
  await page.getByLabel("Label").fill("North vehicle");
  await clickButton(button(page, "Create"));
  const key = await sidebar.locator(".secret").innerText();
  await clickButton(button(page, "Done"));
  await visible(tab("North vehicle"), "Not used this Run");
  const gateway = await connect(field.url, { kind: "gateway", name: "North", key });
  t.after(gateway.close);
  const ended = new Promise(resolve => gateway.watchStatus(resolve));
  await visible(tab("North vehicle"), "Used by North");
  await tab("North vehicle").click();
  same("the key shows once", await sidebar.locator(".secret").count(), 0);
  await clickButton(button(page, "Delete"));
  await visible(page.getByRole("alertdialog"), "North disconnects at once.");
  await clickButton(button(page.getByRole("alertdialog"), "Delete"));
  same("the Gateway's connection", await ended, "closed");
  await button(page, "New key").waitFor();
  same("no keys left", await tab("North vehicle").count(), 0);

  await clickButton(button(page, "System"));
  await clickButton(button(page, "Change password"));
  await page.getByLabel("New password").fill(fresh);
  await page.getByLabel("Again").fill(password);
  await clickButton(button(page, "Change"));
  await visible(sidebar, "The two passwords differ.");
  await page.getByLabel("Again").fill(fresh);
  await clickButton(button(page, "Change"));
  await signIn(page, "admin", fresh);
});

test("A shared file opens on every screen until someone deletes it", async t => {
  const field = await lab(t);
  const [first, second] = [await field.open(), await field.open(1)];
  const log = ["time,note", '22:10:02,"Gate, north"', '22:10:07,"Said ""clear"""', ...Array.from({ length: 1000 }, (_, i) => i + ",ok")].join("\n") + "\n";
  for (const { page } of [first, second]) await page.getByRole("link", { name: "Files", exact: true }).click();
  await first.page.locator("input[type=file]").setInputFiles({ name: "patrol.csv", mimeType: "text/csv", buffer: Buffer.from(log) });
  const open = page => page.locator(".file-view");
  await visible(open(first.page), "patrol.csv");
  same("name as sent", await first.page.locator(".tab b").innerText(), "patrol.csv");

  const { page } = second;
  await page.locator(".tab").filter({ hasText: "patrol.csv" }).click();
  await expect("cells", () => open(page).locator("tbody tr").nth(0).locator("td").allTextContents(), ["22:10:02", "Gate, north"]);
  same("quotes", await open(page).locator("tbody tr").nth(1).locator("td").allTextContents(), ["22:10:07", 'Said "clear"']);
  same("rows drawn", await open(page).locator("tbody tr").count(), 1000);
  await visible(open(page), "First 1,000 lines. Download it for the rest.");
  const [download] = await Promise.all([page.waitForEvent("download"), clickButton(button(open(page), "Download"))]);
  same("download", [download.suggestedFilename(), readFileSync(await download.path(), "utf8")], ["patrol.csv", log]);

  await clickButton(button(open(page), "Add note"));
  await page.getByLabel("Note").fill("North gate");
  await page.keyboard.press("Enter");
  await visible(open(first.page), "North gate");
  await clickButton(button(open(first.page), "Delete"));
  await clickButton(button(first.page.getByRole("alertdialog"), "Delete"));
  await visible(open(page), "No files yet");
  const [{ id }] = field.desk.picture().objects;
  await expect("Core refuses the deleted file", () => field.desk.download(id).then(() => "sent", () => "refused"), "refused");
  await page.goto(page.url().replace("#files", "#map"));
  await panel(page, "Activity");
  for (const line of ["patrol.csv uploaded by", "Note on patrol.csv changed by", "patrol.csv deleted by"])
    await page.locator(".event-row").filter({ hasText: line }).waitFor();
});

test("Cancelling an offline area clears the box. Only the next drag reaches Core", async t => {
  const field = await lab(t);
  await field.startGateway();
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  const { page, frames } = await field.open();
  await page.locator(".home-system h2").click();
  const choose = button(page, "Choose area"), save = button(page, "Download");
  const draw = async (x, y) => {
    await clickButton(choose);
    await visible(page, "Drag a box on the map");
    same("fresh selection", await save.isDisabled(), true);
    await page.mouse.move(810, 390);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.up();
    await visible(page, "Drag again to change it, or press Download.");
  };
  await draw(750, 450);
  await page.keyboard.press("Escape");
  await choose.waitFor();
  same("cancelled locally", field.desk.current.area, undefined);
  await draw(880, 315);
  await clickButton(save);
  await visible(page, "Ready without internet");
  const { area } = field.desk.current;
  same("area ready", area.status, "ready");
  const { west, east, south, north } = area.outline;
  same("ordered corners", west < east && south < north, true);
  same("area in the browser", frames.findLast(f => f.records?.area)?.records.area, area);
  same("one selection", (await field.desk.activity()).filter(e => e.type === "areaSelected").length, 1);
});

test("System controls the real Gateway and grants and removes Plugin control", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const operator = await field.open();
  const { page } = operator;
  const scout = await field.asset("Scout");
  const plugin = await connect(field.url, { kind: "plugin", name: "Patrol", installationId: "patrol" });
  field.observe("Patrol", plugin);
  t.after(plugin.close);
  // Core is too busy for the first question about its maps. The page asks again.
  await page.route("**/maps/providers", route => route.fulfill({ status: 503 }), { times: 1 });
  await page.locator(".home-system h2").click();
  const node = name => page.locator(".diagram .node").filter({ hasText: name });
  await node("OpenFreeMap").waitFor();
  await node("Patrol").click();
  const permission = page.getByRole("checkbox", { name: "May command Assets" });
  for (const allowed of [false, true, false]) {
    if (await permission.isChecked() !== allowed) await permission.click();
    await expect("permission on System", () => permission.isChecked(), allowed);
    await expect("permission at Plugin", () => plugin.mayCommandAssets(plugin.session.id), allowed);
    const result = await plugin.request({ type: "command", requestId: "go", assetId: scout.id, action: { command: "return-home" } });
    same("control decision", result.type, allowed ? "accepted" : "refused");
  }
  await order(scout, ["T1"]);
  await scout.do("confirm");
  await scout.do("start");
  await node("North").click();
  await reading(page, "Fieldlink", "IP");
  async function edit(label, value) {
    const form = page.locator("form.setting").filter({ hasText: label });
    await form.locator("input").fill(value);
    await clickButton(button(form, "Save"));
    return form;
  }
  const diagnostics = page.locator("form.setting").filter({ hasText: "diagnostics" });
  await diagnostics.locator("input").fill("1..2");
  same("malformed numbers cannot be saved", await button(diagnostics, "Save").isDisabled(), true);
  await diagnostics.locator("input").press("Enter");
  await visible(await edit("diagnostics", "0"), "Use a whole number of seconds from 1 to 3600.");
  await visible(await edit("File data", "1025"), "Use a whole number from 1 to 1024 KiB per chunk.");
  await edit("diagnostics", "2");
  await expect("diagnostic interval", () => desk.picture().gateways[0].settings.diagnosticInterval.value, 2);
  await edit("File data", "32");
  await expect("saved chunk size", () => desk.picture().gateways[0].fieldlink.settings.chunkSize.value, 32);
  await clickButton(button(page, "Restart Fieldlink"));
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText(/1 Asset loses contact/).waitFor();
  await clickButton(button(dialog, "Restart"));
  await page.locator(".pane:not([inert]) .history").getByText("North restarted its Fieldlink").waitFor();
  await expect("Fieldlink came back with Scout", () => desk.asset(scout.id).contact.status, "yes");
  operator.hold();
  await edit("diagnostics", "3");
  await field.disconnect();
  await expect("Gateway went offline", () => desk.picture().gateways[0].contact.status, "no");
  operator.release();
  await visible(page.getByRole("status"), "The Gateway is offline. Try again when it reconnects.");
  await field.reconnect();
  await expect("Gateway rejoined", () => desk.asset(scout.id).contact.status, "yes");
  same("offline edit was not queued", desk.picture().gateways[0].settings.diagnosticInterval.value, 2);
  const other = await field.open(1);
  const otherId = other.frames.find(f => f.type === "snapshot").session.id;
  await page.locator('.diagram [data-node="' + otherId + '"]').click();
  operator.hold();
  await clickButton(button(page, "Disconnect"));
  other.down();
  await expect("second device left", async () => (await desk.activity()).some(e =>
    e.type === "disconnected" && e.session.id === otherId), true);
  operator.release();
  await visible(page.getByRole("status"), "That device is no longer connected.");
  await node("Scout").click();
  await reading(page, "Task", "Return home T1");
});

test("Review unfinished work, cancel it, then end the Run with reports at both links", async t => {
  const field = await lab(t);
  const { desk } = field;
  const run = desk.run;
  await field.startGateway();
  const first = await field.open();
  const { page } = first;
  const scout = await field.asset("Scout");
  const original = scout.id;
  await scout.do("drive", 0);
  await map(page, "Scout");
  await clickButton(button(page, "Return home"));
  await order(scout, ["T1"]);
  await scout.do("confirm");
  await scout.do("start");
  await reading(page, "Task", "Return home T1");
  const admin = await field.open(1);
  const system = admin.page;
  await system.locator(".home-system h2").click();
  await visible(system.locator(".work-row"), "Return home T1, running");
  const end = () => clickButton(button(system, "End Run"));
  await end();
  const dialog = system.getByRole("alertdialog");
  await dialog.getByText(/1 Task is unfinished/).waitFor();
  await clickButton(button(dialog, "Cancel"));
  await clickButton(button(system.locator(".work-row"), "Cancel"));
  await visible(system.locator(".work-row"), "Cancelling");
  await order(scout, ["T1"], ["T1"]);
  await scout.do("cancel");
  await reading(system, "Unfinished", "No Tasks");
  same("cancellation alone did not end the Run", desk.run, run);
  await clickButton(button(page, "Return home"));
  await order(scout, ["T2"]);
  await scout.do("confirm");
  await scout.do("start");
  await visible(system.locator(".work-row"), "Return home T2, running");

  await field.disconnect();
  await reading(page, "Contact", "Lost");
  await scout.do("battery", 33);
  const pending = () => readdirSync(field.instance).filter(f => f.startsWith("report-") && f.endsWith(".json")).length;
  await expect("Gateway has the battery report", pending, 1);
  await scout.receipt();
  await scout.do("disconnect");
  await scout.do("drive", 1);
  await end();
  await dialog.getByText(/cannot stop physical motion/).waitFor();
  await clickButton(button(dialog, "End Run"));
  await expect("new Run", () => desk.run !== run, true);
  const archive = field.archive(run);
  same("closed log kept T2", archive.some(e => e.update?.taskId === "T2" && e.update.state === "running"), true);
  await expect("new Run reached both pages", () => [first, admin].map(s => s.frames.findLast(f => f.type === "snapshot")?.run), [desk.run, desk.run]);
  await reading(system, "Unfinished", "No Tasks");
  await expect("old registration gone", () => page.locator(".tab").count(), 0);
  await field.reconnect();
  await expect("old Gateway reports dropped", pending, 0);
  await scout.do("reconnect");
  await expect("fresh assignment", () => scout.id !== original, true);
  await order(scout, []);
  await expect("Fieldlink caught up", () => desk.asset(scout.id)?.catchingUp, false);
  await scout.do("battery", 99);
  await visible(page.locator(".tab"), "99%");
  await browsers(desk, first, admin);
  const live = desk.asset(scout.id);
  same("fresh work", [desk.picture().tasks, live.wantedQueue, live.requestedSettings], [[], [], {}]);
  same("only the new battery", live.reports.map(m => m.percentage), [99]);
  same("no old trail", (await desk.trail(scout.id)).points, []);
  same("archive unchanged", field.archive(run), archive);
});

test("An End Run confirmation expires when another operator ends the Run", async t => {
  const field = await lab(t);
  const { desk } = field;
  const { page } = await field.open();
  await page.locator(".home-system h2").click();
  await clickButton(button(page, "End Run"));
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  await desk.request({ type: "endRun", run: desk.run, requestId: "end" });
  await visible(page.getByRole("status"), "A new Run started");
  same("old confirmation closed", await dialog.count(), 0);
});

test("The map opens even when Core was lost as the page opened", async t => {
  const field = await lab(t);
  const { page, tab } = await field.open();
  let refused = 0, lost = true;
  // Core answers 403 to a page it has lost.
  await page.context().route("**/maps", route => lost && route.request().frame().page() !== page ? (refused++, route.fulfill({ status: 403 })) : route.continue());
  const late = await tab(), canvas = late.locator("canvas.maplibregl-canvas");
  await expect("asked again", () => refused > 3, true);
  same("no map yet", await canvas.count(), 0);
  lost = false;
  await canvas.waitFor();
});

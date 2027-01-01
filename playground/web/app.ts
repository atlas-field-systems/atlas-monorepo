import { button, element, form, get, input, select, submit } from "./dom.ts";
import { setup } from "../setup.ts";
import { empty, twoRovers, type Action, type AtRover, type Frame, type Link, type Playground, type Rover } from "../model.ts";
import { sidebar } from "./sidebar.ts";
import { assetType, activity, compare, coords, network, stateAt, type Selection } from "./network.ts";
import { cutButton, linkEditor } from "./links.ts";
import { trace } from "./trace.ts";

function position(form: HTMLFormElement) {
  const data = new FormData(form);
  return { latitude: Number(data.get("latitude")), longitude: Number(data.get("longitude")) };
}

function setupName({ setup }: Frame) {
  if (!setup.gateways.length && !setup.people.length) return "Empty";
  return setup.rovers.length === 2 && setup.rovers.every((r, i) => r.key === twoRovers.rovers[i]!.key)
    && setup.gateways.length === 1 ? "Two rovers" : "Setup";
}

export function mount(client: Playground): void {
  let frame: Frame;
  let selection: Selection;
  let focus: ReturnType<typeof inspect>;
  const notice = get("#notice");
  const dialog = get<HTMLDialogElement>("dialog");
  const scope = select("#scope");
  const reports = input("#reports");
  const show = sidebar(choose, () => frame);
  const movement = get("#movement");
  function moveForm(open: boolean) {
    movement.hidden = !open;
    button("move-toggle").setAttribute("aria-expanded", String(open));
  }
  button("move-toggle").onclick = () => moveForm(!!movement.hidden);
  let positionEdited = false;
  const draw = network(get("#tree"), choose);
  const edit = linkEditor(act);

  function error(message: string) {
    notice.toggleAttribute("data-error", !!message && !dialog.open);
    (dialog.open ? get("[role=alert]") : notice).textContent = message;
  }

  async function act(action: Action) {
    error("");
    if (action.kind === "load") notice.textContent = "Starting a fresh Run…";
    try {
      const receipt = await client.act(frame.run, action);
      if (!receipt.applied) error(receipt.reason);
      else notice.textContent = "";
      return receipt.applied;
    } catch (e) {
      error(String(e));
      return false;
    }
  }

  function choose(target: Selection) {
    show("inspector");
    selection = target;
    if (target.kind === "rover") roverControls(target.rover);
    moveForm(false);
    positionEdited = false;
    input("#reason").value = "";
    const local = "rover" in target && frame.rovers.find(r => r.key === target.rover);
    if (local) {
      input("#battery input").value = String(local.battery ?? 78);
      input("#tilt input").value = String(local.elevation ?? -45);
    }
    render();
  }

  function roverControls(key: string) {
    submit("battery", () => act({ kind: "battery", rover: key, percentage: input("#battery input").valueAsNumber }));
    submit("tilt", () => act({ kind: "tilt", rover: key, elevation: input("#tilt input").valueAsNumber }));
    submit("sighting", event => {
      const sensor = event.submitter === get('#sighting button[value="camera"]') ? "camera" : "radar";
      return act({ kind: "observe", rover: key, sensor, confidence: input("#sighting input").valueAsNumber / 100 });
    });

    form("move").oninput = () => { positionEdited = true; };
    submit("move", async () => {
      if (await act({ kind: "move", rover: key, position: position(form("move")) })) {
        moveForm(false);
        positionEdited = false;
      }
    });
  }

  function showRover(rover: Rover) {
    const { key, name, via } = rover;
    const { local } = stateAt(frame, rover);
    const link: Link = { kind: "field", rover: key };
    const lost = cutButton("quick", frame, link, act);
    get("#sensor").hidden = rover.type !== "sensor";
    get("#tasks").hidden = rover.type === "sensor";
    get("#telemetry").hidden = !local?.assignment && !local?.awaitingReassignment;
    get("#assignment").textContent = assetType(rover) + " " + (local?.assignment?.assetId ?? "");
    get("#activity").textContent = activity(rover, local);
    get("#name").textContent = name;
    const enabled = local?.enabled;
    button("connection").textContent = enabled ? "Disconnect" : "Connect";
    button("connection").onclick = () => act({ kind: enabled ? "disconnect" : "connect", rover: key });
    get("#coords").textContent = coords(local?.position ?? rover.route[0]);
    button("move-toggle").disabled = !local;
    if (local && movement.hidden && !positionEdited) {
      input("#move [name=latitude]").value = String(local.position.latitude);
      input("#move [name=longitude]").value = String(local.position.longitude);
    }
    showTasks(rover, local);
    const gateway = frame.setup.gateways.find(g => g.key === via)!;
    button("field").textContent = gateway.name + (lost ? " · Cut" : "") + " ›";
    button("field").onclick = () => choose(link);
  }

  function showTasks({ key, mode }: Rover, local?: AtRover) {
    const modeSelect = select("#mode");
    if (modeSelect.value !== mode) modeSelect.value = mode;
    modeSelect.disabled = !local;
    modeSelect.onchange = async () => {
      const next = modeSelect.value === "auto" ? "auto" : "manual";
      if (!await act({ kind: "mode", rover: key, mode: next })) modeSelect.value = mode;
    };

    const work = local?.received;
    const order = work?.tasks.map(t => t.id) ?? [];
    const queue = local?.queue ?? [];
    get("#order").textContent = work ? order.join(", ") || "Empty" : "None";
    get("#queue").textContent = local ? queue.join(", ") || "Empty" : "None";
    get("#settings").textContent = [
      work?.requestedSettings.pause && "Pause requested",
      work?.cancellations.length && "Cancel " + work.cancellations.join(", "),
    ].filter(Boolean).join(" · ");
    const manual = mode === "manual";
    const task = queue[0];
    const running = local?.latest.some(u => u.taskId === task && u.state === "running");
    get("#transitions").hidden = !manual;
    const unfinished = order.filter(id => !local?.latest.some(update => update.taskId === id && update.state !== "running"));
    button("confirm").disabled = !work || unfinished.join() === queue.join();
    button("confirm").onclick = () => act({ kind: "confirm", rover: key, order });
    button("start").hidden = !!running;
    button("start").disabled = !task;
    button("finish").hidden = !running;
    form("fail").hidden = !manual || !running;
    if (!task) return;
    button("start").onclick = () => act({ kind: "start", rover: key, task });
    button("finish").onclick = () => act({ kind: "finish", rover: key, task });
    submit("fail", async () => {
      const reason = input("#reason");
      if (await act({ kind: "fail", rover: key, task, reason: reason.value.trim() })) reason.value = "";
    });
  }

  function showLink(link: Link, up: string, down: string, shared?: Rover[]) {
    get("#kind").textContent = link.kind === "field" ? "IP Fieldlink" : "DataLink";
    get("#endpoints").textContent = up + " ↔ " + down;
    get("#group").textContent = shared?.length ? "Shared by " + shared.map(r => r.name).join(", ") : "";
    edit(frame, link, up, down);
    const controls = button("controls");
    controls.textContent = link.kind === "field" ? down + " controls" : "+ Add Asset";
    controls.onclick = () => link.kind === "field" ? choose({ kind: "rover", rover: link.rover }) : create(true, link.gateway);
  }

  function showCore() {
    get("#run").textContent = frame.run;
    get("#gateways").replaceChildren(...frame.core.picture.gateways.map(gateway => {
      const row = element("div", "", "row");
      row.append(element("b", gateway.name), element("span", [gateway.id, ({ yes: "In contact", no: "No contact", unknown: "Unknown" })[gateway.contact.status], gateway.health].filter(Boolean).join(" · ")));
      return row;
    }));
  }

  function showTrace() {
    get("#events").replaceChildren(trace(frame, scope.selectedIndex ? focus : undefined, reports.checked));
  }
  scope.onchange = reports.onchange = showTrace;

  function inspect(target: Selection) {
    const { rovers, gateways } = frame.setup;
    const name = (key: string) => gateways.find(g => g.key === key)!.name;
    if (target.kind === "core") { showCore(); return; }
    if (target.kind === "uplink") {
      const subject = name(target.gateway);
      const shared = rovers.filter(r => r.via === target.gateway);
      showLink(target, "Core", subject, shared);
      return { gateway: target.gateway, subject, rovers: shared };
    }
    const rover = rovers.find(r => r.key === target.rover)!;
    if (target.kind === "rover") showRover(rover);
    else showLink(target, name(rover.via), rover.name);
    return { gateway: rover.via, subject: rover.name, rovers: [rover] };
  }

  function render() {
    const { gateways, rovers } = frame.setup;
    get("#interface").setAttribute("href", frame.interfaceUrl);
    button("setup").textContent = setupName(frame) + " ▾";
    button("asset").disabled = !gateways.length;
    button("asset").title = gateways.length ? "" : "Add a Gateway first";
    const status = get("#status");
    const live = frame.core.status === "live";
    get("#status b").textContent = live ? "live" : "lost";
    get("#clock").textContent = new Date().toISOString().slice(11, 19) + "Z";
    status.className = live ? "ok" : "hot";
    const panel = selection.kind === "field" || selection.kind === "uplink" ? "link" : selection.kind;
    for (const id of ["rover", "core", "link"]) get("#" + id).hidden = panel !== id;
    focus = inspect(selection);
    draw(frame, selection);
    get("#comparison").replaceChildren(compare(frame, focus?.rovers ?? rovers));
    const follow = get<HTMLOptionElement>("#follow");
    const subject = focus?.subject;
    if (follow.textContent !== "Follow " + subject) follow.textContent = "Follow " + subject;
    follow.hidden = !focus;
    if (follow.hidden) scope.selectedIndex = 0;
    showTrace();

    showPatrol();
    showPeople(frame.setup.people);
  }

  function showPatrol() {
    const { patrol } = frame;
    button("patrol").textContent = patrol ? "Disconnect Patrol" : "Connect Patrol";
    get("#plugin").hidden = !patrol;
    if (!patrol) return;

    get("#access").textContent = patrol.allowed ? "May command Assets" : "Read only";
    const picker = select("#recall select");
    const targets = frame.setup.rovers.filter(r => r.type !== "sensor" && stateAt(frame, r).local?.assignment);
    const keys = JSON.stringify(targets.map(r => [r.name, r.key]));
    if (picker.dataset.keys === keys) return;
    picker.dataset.keys = keys;
    const selected = picker.value;
    picker.replaceChildren(...targets.map(r => new Option(r.name, r.key, false, r.key === selected)));
    get<HTMLButtonElement>("#recall button").disabled = !targets.length;
  }

  function showPeople(people: string[]) {
    const list = get("#participants");
    const names = JSON.stringify(people);
    if (list.dataset.names === names) return;
    list.dataset.names = names;
    list.replaceChildren(...people.map(name => {
      const row = element("div", "", "row");
      const leave = element("button", "Leave");
      leave.onclick = () => act({ kind: "leave", name });
      row.append(element("b", name), leave);
      return row;
    }));
  }

  button("patrol").onclick = () => act({ kind: "patrol", connected: !frame.patrol });
  submit("recall", () => act({ kind: "recall", rover: select("#recall select").value }));

  function peopleView(open: boolean) {
    show(open ? "people" : "inspector");
    if (open) input("#join input").focus();
  }
  button("network-tab").onclick = () => peopleView(false);
  button("people-tab").onclick = button("person").onclick = () => peopleView(true);
  submit("join", async () => {
    const person = input("#join input");
    if (await act({ kind: "join", name: person.value.trim() })) person.value = "";
  });

  function create(asset: boolean, via?: string) {
    const createForm = form("create");
    createForm.reset();
    get("dialog h2").textContent = asset ? "Add Asset" : "Add Gateway";
    get("[role=alert]").textContent = "";
    const fields = get<HTMLFieldSetElement>("fieldset");
    fields.hidden = fields.disabled = button("stage").hidden = !asset;
    const display = input("[name=display]");
    const key = input("[name=key]");
    let edited = false;
    key.oninput = () => { edited = true; };
    display.oninput = () => {
      if (!edited) key.value = display.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
    };
    const type = select("[name=type]");
    const altitude = input("[name=altitude]");
    function assetFields() {
      altitude.disabled = get("#altitude").hidden = type.value === "rover";
      altitude.value = type.value === "sensor" ? "200" : "100";
      select("[name=mode]").parentElement!.hidden = type.value === "sensor";
    }
    type.onchange = assetFields;
    assetFields();
    const gateway = select("[name=via]");
    gateway.replaceChildren(...frame.setup.gateways.map(g => new Option(g.name, g.key)));
    if (via) gateway.value = via;
    const start = (focus?.rovers ?? frame.setup.rovers)[0]?.route[0] ?? twoRovers.rovers[0].route[0];
    input("dialog [name=latitude]").value = String(start.latitude);
    input("dialog [name=longitude]").value = String(start.longitude);
    submit("create", async event => {
      const identity = { name: display.value.trim(), key: key.value.trim() };
      const applied = await act(asset ? {
        kind: "addRover",
        rover: {
          ...identity, via: gateway.value, staged: event.submitter === button("stage"),
          type: type.value === "quadcopter" || type.value === "sensor" ? type.value : "rover",
          route: [{ ...position(createForm), ...(!altitude.disabled && { altitude: altitude.valueAsNumber }) }],
          mode: select("[name=mode]").value === "manual" ? "manual" : "auto",
        },
      } : { kind: "addGateway", gateway: identity });
      if (applied) {
        dialog.close();
        peopleView(false);
      }
    });
    dialog.showModal();
  }
  button("gateway").onclick = button("add-gateway").onclick = () => create(false);
  button("asset").onclick = () => create(true);
  button("cancel").onclick = () => dialog.close();

  button("two").onclick = () => act({ kind: "load", setup: twoRovers });
  button("empty").onclick = () => act({ kind: "load", setup: empty });
  button("save").onclick = () => {
    const download = element("a");
    download.href = URL.createObjectURL(new Blob([JSON.stringify(frame.setup, null, 2) + "\n"], { type: "application/json" }));
    download.download = "atlas-setup.json";
    download.click();
    URL.revokeObjectURL(download.href);
  };
  const file = input("#file");
  button("load").onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    file.value = "";
    try {
      const parsed = setup.safeParse(JSON.parse(await selected.text()));
      if (!parsed.success) return error("Error: " + parsed.error.issues[0]!.message);
      await act({ kind: "load", setup: parsed.data });
    } catch (e) {
      error("Cannot load setup · " + String(e));
    }
  };
  for (const menu of document.querySelectorAll<HTMLElement>("[popover]")) {
    menu.addEventListener("click", event => {
      if (event.target instanceof HTMLButtonElement) menu.hidePopover();
    }, true);
  }

  async function watch() {
    let run: string | undefined;
    for await (frame of client.watch()) {
      if (run !== frame.run) {
        run = frame.run;
        document.body.classList.add("ready");
        button("find").disabled = false;
        get("main").hidden = get(".trace").hidden = false;
        notice.textContent = "";
        dialog.close();
        const first = frame.setup.rovers.at(0);
        choose(first ? { kind: "rover", rover: first.key } : { kind: "core" });
      } else render();
    }
  }

  function disconnected(cause?: Error) {
    dialog.close();
    get("#status").className = "hot";
    get("#status").textContent = "Connection lost";
    const core = document.querySelector("#core-status");
    if (core) {
      core.textContent = "Stale";
      core.className = "hot";
    }
    button("find").disabled = true;
    for (const control of document.querySelectorAll("main button, main input, main select")) {
      control.setAttribute("disabled", "");
    }
    error("Playground disconnected" + (cause ? " · " + String(cause) : ""));
  }
  void watch().then(() => disconnected(), disconnected);
}

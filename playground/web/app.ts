import { empty, twoRovers, type Action, type AtRover, type Frame, type Link, type Playground, type Rover } from "../model.ts";
import { sidebar } from "./sidebar.ts";
import { assetType, activity, compare, coords, cut, element, network, stateAt, type Selection } from "./network.ts";
import { linkEditor } from "./links.ts";
import { trace } from "./trace.ts";

const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const button = (id: string) => get<HTMLButtonElement>("#" + id);
const input = (selector: string) => get<HTMLInputElement>(selector);
const select = (selector: string) => get<HTMLSelectElement>(selector);
const form = (id: string) => get<HTMLFormElement>("#" + id);

function position(form: HTMLFormElement) {
  const data = new FormData(form);
  return { latitude: Number(data.get("latitude")), longitude: Number(data.get("longitude")) };
}

function setupName({ setup }: Frame) {
  if (!setup.gateways.length && !setup.people.length) return "Empty";
  return setup.rovers.length === 2 && setup.rovers.every((r, i) => r.key === twoRovers.rovers[i].key)
    && setup.gateways.length === 1 ? "Two rovers" : "Setup";
}

export function mount(client: Playground): void {
  let frame: Frame;
  let selection: Selection;
  let focused: Rover[];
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

  function showRover(rover: Rover) {
    const { key, name, via } = rover;
    const { local } = stateAt(frame, rover);
    const link: Link = { kind: "field", rover: key };
    const lost = cut(frame, link);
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
    button("quick").textContent = lost ? "Restore" : "Cut";
    button("quick").className = lost ? "primary" : "danger";
    button("quick").onclick = () => act({ kind: lost ? "restore" : "cut", link });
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
    button("start").onclick = () => act({ kind: "start", rover: key, task });
    button("finish").hidden = !running;
    button("finish").onclick = () => act({ kind: "finish", rover: key, task });
    form("fail").hidden = !manual || !running;
    form("fail").onsubmit = async event => {
      event.preventDefault();
      const reason = input("#reason");
      if (await act({ kind: "fail", rover: key, task, reason: reason.value.trim() })) reason.value = "";
    };
  }

  form("battery").onsubmit = event => {
    event.preventDefault();
    void act({ kind: "battery", rover: focused[0].key, percentage: input("#battery input").valueAsNumber });
  };
  form("tilt").onsubmit = event => {
    event.preventDefault();
    void act({ kind: "tilt", rover: focused[0].key, elevation: input("#tilt input").valueAsNumber });
  };
  form("sighting").onsubmit = event => {
    event.preventDefault();
    const sensor = event.submitter === get('#sighting button[value="camera"]') ? "camera" : "radar";
    void act({ kind: "observe", rover: focused[0].key, sensor, confidence: input("#sighting input").valueAsNumber / 100 });
  };

  form("move").oninput = () => { positionEdited = true; };
  form("move").onsubmit = async event => {
    event.preventDefault();
    if (await act({ kind: "move", rover: focused[0].key, position: position(form("move")) })) {
      moveForm(false);
      positionEdited = false;
    }
  };

  function showLink(link: Link) {
    const field = link.kind === "field";
    const gateway = frame.setup.gateways.find(g => g.key === (field ? focused[0].via : link.gateway))!;
    const up = field ? gateway.name : "Core";
    const down = field ? focused[0].name : gateway.name;
    get("#kind").textContent = field ? "IP Fieldlink" : "DataLink";
    get("#endpoints").textContent = up + " ↔ " + down;
    get("#group").textContent = !field && focused.length ? "Shared by " + focused.map(r => r.name).join(", ") : "";
    edit(frame, link, up, down);
    button("controls").textContent = field ? down + " controls" : "+ Add Asset";
    button("controls").onclick = () => field ? choose({ kind: "rover", rover: link.rover }) : create(true, gateway.key);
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
    const gateway = selection.kind === "uplink" ? selection.gateway : focused[0]?.via;
    const focus = scope.selectedIndex ? { gateway, rovers: focused } : undefined;
    get("#events").replaceChildren(trace(frame, focus, reports.checked));
  }
  scope.onchange = reports.onchange = showTrace;

  function render() {
    const target = selection;
    const { rovers, gateways } = frame.setup;
    focused = rovers.filter(r => {
      if (target.kind === "core") return true;
      return target.kind === "uplink" ? r.via === target.gateway : r.key === target.rover;
    });
    get("#interface").setAttribute("href", frame.interfaceUrl);
    button("setup").textContent = setupName(frame) + " ▾";
    button("asset").disabled = !gateways.length;
    button("asset").title = gateways.length ? "" : "Add a Gateway first";
    const status = get("#status");
    status.querySelector("b")!.textContent = frame.core.status === "live" ? "live" : "lost";
    get("#clock").textContent = new Date().toISOString().slice(11, 19) + "Z";
    status.className = frame.core.status === "live" ? "ok" : "hot";
    get("#rover").hidden = target.kind !== "rover";
    get("#core").hidden = target.kind !== "core";
    get("#link").hidden = target.kind !== "field" && target.kind !== "uplink";
    if (target.kind === "rover") showRover(focused[0]);
    else if (target.kind === "core") showCore();
    else showLink(target);
    draw(frame, target);
    get("#comparison").replaceChildren(compare(frame, focused));
    const follow = get<HTMLOptionElement>("#follow");
    const subject = target.kind === "uplink" ? gateways.find(g => g.key === target.gateway)!.name : focused[0]?.name;
    if (follow.textContent !== "Follow " + subject) follow.textContent = "Follow " + subject;
    follow.hidden = target.kind === "core";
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
  form("recall").onsubmit = event => {
    event.preventDefault();
    void act({ kind: "recall", rover: select("#recall select").value });
  };

  function peopleView(open: boolean) {
    show(open ? "people" : "inspector");
    if (open) input("#join input").focus();
  }
  button("network-tab").onclick = () => peopleView(false);
  button("people-tab").onclick = button("person").onclick = () => peopleView(true);
  form("join").onsubmit = async event => {
    event.preventDefault();
    const person = input("#join input");
    if (await act({ kind: "join", name: person.value.trim() })) person.value = "";
  };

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
    const start = focused[0]?.route[0] ?? twoRovers.rovers[0].route[0];
    input("dialog [name=latitude]").value = String(start.latitude);
    input("dialog [name=longitude]").value = String(start.longitude);
    createForm.onsubmit = async event => {
      event.preventDefault();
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
    };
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
    const setup = file.files?.[0];
    if (!setup) return;
    file.value = "";
    try {
      await act({ kind: "load", setup: JSON.parse(await setup.text()) });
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
    for await (const next of client.watch()) {
      const fresh = frame?.run !== next.run;
      frame = next;
      if (fresh) {
        document.body.classList.add("ready");
        button("find").disabled = false;
        get("main").hidden = get(".trace").hidden = false;
        notice.textContent = "";
        dialog.close();
        const first = frame.setup.rovers[0];
        choose(first ? { kind: "rover", rover: first.key } : { kind: "core" });
      } else render();
    }
  }

  function disconnected(cause?: unknown) {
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
  watch().then(disconnected, disconnected);
}

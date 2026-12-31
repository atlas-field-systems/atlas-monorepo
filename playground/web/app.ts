import { empty, twoRovers, type Action, type Frame, type Link, type Playground, type Rover } from "../model.ts";
import { compare, coords, cut, element, network, stateAt, type Selection } from "./network.ts";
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
  const movement = get<HTMLDetailsElement>("#movement");
  let positionEdited = false;
  const draw = network(get("#tree"), choose);
  const edit = linkEditor(act);

  function error(message: string) {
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
    selection = target;
    movement.open = false;
    positionEdited = false;
    input("#reason").value = "";
    render();
  }

  function showRover(rover: Rover) {
    const { key, name, via, mode } = rover;
    const { local } = stateAt(frame, rover);
    const link: Link = { kind: "field", rover: key };
    const lost = cut(frame, link);
    get("#assignment").textContent = local?.assignment?.assetId ?? (rover.staged ? "Staged" : "");
    get("#name").textContent = name;
    const enabled = local?.enabled;
    button("connection").textContent = enabled ? "Disconnect" : "Connect";
    button("connection").onclick = () => act({ kind: enabled ? "disconnect" : "connect", rover: key });
    get("#coords").textContent = coords(local?.position ?? rover.route[0]);
    movement.hidden = !local;
    if (local && !movement.open && !positionEdited) {
      input("#move [name=latitude]").value = String(local.position.latitude);
      input("#move [name=longitude]").value = String(local.position.longitude);
    }
    const modeSelect = select("#mode");
    if (modeSelect.value !== mode) modeSelect.value = mode;
    modeSelect.disabled = !local;
    modeSelect.onchange = async () => {
      if (!await act({ kind: "mode", rover: key, mode: modeSelect.value === "auto" ? "auto" : "manual" })) modeSelect.value = mode;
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
    const gateway = frame.setup.gateways.find(g => g.key === via)!;
    button("field").textContent = name + " ↔ " + gateway.name;
    button("field").onclick = () => choose(link);
    button("quick").textContent = lost ? "Restore" : "Cut";
    button("quick").className = lost ? "primary" : "danger";
    button("quick").onclick = () => act({ kind: lost ? "restore" : "cut", link });
  }

  form("move").oninput = () => { positionEdited = true; };
  form("move").onsubmit = async event => {
    event.preventDefault();
    if (await act({ kind: "move", rover: focused[0].key, position: position(form("move")) })) {
      movement.open = false;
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
    button("controls").textContent = field ? down + " controls" : "＋ Add Asset";
    button("controls").onclick = () => field ? choose({ kind: "rover", rover: link.rover }) : create(true, gateway.key);
  }

  function showCore() {
    get("#run").textContent = frame.run;
    get("#gateways").replaceChildren(...frame.core.picture.gateways.map(gateway => {
      const row = element("div", "", "row");
      row.append(element("b", gateway.name), element("span", [gateway.id, gateway.contact.status, gateway.health].filter(Boolean).join(" · ")));
      return row;
    }));
  }

  function showTrace() {
    get("#events").replaceChildren(trace(frame, scope.selectedIndex ? focused : undefined, reports.checked));
  }
  scope.onchange = reports.onchange = showTrace;

  function render() {
    const target = selection;
    const { rovers, people, gateways } = frame.setup;
    focused = rovers.filter(r => target.kind === "core" || (target.kind === "uplink" ? r.via === target.gateway : r.key === target.rover));
    get("#interface").setAttribute("href", frame.interfaceUrl);
    button("setup").textContent = setupName(frame) + " ▾";
    button("asset").disabled = !gateways.length;
    button("asset").title = gateways.length ? "" : "Add a Gateway first";
    const status = get("#status");
    status.textContent = "Core " + frame.core.status;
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

    const list = get("#participants");
    if (list.dataset.names !== JSON.stringify(people)) {
      list.dataset.names = JSON.stringify(people);
      list.replaceChildren(...people.map(name => {
        const row = element("div", "", "row");
        const leave = element("button", "Leave");
        leave.onclick = () => act({ kind: "leave", name });
        row.append(element("b", name), leave);
        return row;
      }));
    }
  }

  function peopleView(open: boolean) {
    get("#people").hidden = !open;
    get("#network").hidden = open;
    button("people-tab").setAttribute("aria-pressed", String(open));
    button("network-tab").setAttribute("aria-pressed", String(!open));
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
          ...identity, via: gateway.value, route: [position(createForm)], staged: event.submitter === button("stage"),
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
        get("main").hidden = get(".trace").hidden = false;
        notice.textContent = "";
        dialog.close();
        peopleView(false);
        const first = frame.setup.rovers[0];
        choose(first ? { kind: "rover", rover: first.key } : { kind: "core" });
      } else render();
    }
    notice.textContent = "Playground disconnected";
  }
  watch().catch(e => error(String(e)));
}

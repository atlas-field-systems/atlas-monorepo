import type { Frame } from "../model.ts";
import { assetType, element, type Selection } from "./network.ts";

export function sidebar(choose: (selection: Selection) => void, current: () => Frame) {
  const aside = document.querySelector("aside")!;
  const edge = document.querySelector<HTMLElement>(".edge")!;
  const search = document.querySelector<HTMLInputElement>("#finder input")!;
  const results = document.querySelector("#results")!;
  const find = document.querySelector<HTMLButtonElement>("#find")!;
  const panels = ["inspector", "people", "finder"] as const;
  function show(panel: typeof panels[number]) {
    for (const id of panels) document.getElementById(id)!.hidden = panel !== id;
    document.querySelector("#people-tab")!.setAttribute("aria-pressed", String(panel === "people"));
    document.querySelector("#network-tab")!.setAttribute("aria-pressed", String(panel === "inspector"));
  }
  function resize(width: number) {
    const size = Math.round(Math.max(260, Math.min(width, window.innerWidth / 2, 540)));
    document.body.style.setProperty("--sidebar", size + "px");
    edge.setAttribute("aria-valuenow", String(size));
  }
  edge.onpointerdown = e => edge.setPointerCapture(e.pointerId);
  edge.onpointermove = e => {
    if (edge.hasPointerCapture(e.pointerId)) resize(e.clientX);
  };
  edge.onkeydown = e => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      resize(aside.offsetWidth + (e.key === "ArrowRight" ? 12 : -12));
    }
  };

  function filter() {
    const { gateways, rovers } = current().setup;
    const query = search.value.toLowerCase().trim();
    results.replaceChildren();
    function add(name: string, detail: string, selection: Selection) {
      if (!(name + " " + detail).toLowerCase().includes(query)) return;
      const button = element("button");
      button.append(element("b", name), element("span", detail));
      button.onclick = () => choose(selection);
      results.append(button);
    }
    add("Core", "Open Run", { kind: "core" });
    for (const gateway of gateways) {
      add(gateway.name, "Gateway · DataLink", { kind: "uplink", gateway: gateway.key });
      for (const rover of rovers.filter(r => r.via === gateway.key)) {
        add(rover.name, assetType(rover) + " · " + gateway.name, { kind: "rover", rover: rover.key });
        add(rover.name + " ↔ " + gateway.name, "IP Fieldlink", { kind: "field", rover: rover.key });
      }
    }
    if (!results.childElementCount) results.append(element("small", "No matches"));
  }
  find.onclick = () => {
    show("finder");
    search.value = "";
    filter();
    search.focus();
  };
  search.oninput = filter;
  search.onkeydown = e => {
    if (e.key === "Enter") results.querySelector("button")?.click();
  };
  function close() {
    show("inspector");
    find.focus();
  }
  document.getElementById("close-find")!.onclick = close;
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !document.getElementById("finder")!.hidden) close();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !document.querySelector("dialog[open]")) {
      e.preventDefault();
      find.click();
    }
  });
  return show;
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

export const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
export const button = (id: string) => document.querySelector<HTMLButtonElement>("#" + id)!;
export const input = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
export const select = (selector: string) => document.querySelector<HTMLSelectElement>(selector)!;
export const form = (id: string) => document.querySelector<HTMLFormElement>("#" + id)!;

export function submit(id: string, send: (event: SubmitEvent) => void | Promise<unknown>) {
  form(id).onsubmit = event => {
    event.preventDefault();
    return send(event);
  };
}

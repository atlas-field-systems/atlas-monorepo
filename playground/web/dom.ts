export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

export const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
export const button = (id: string) => get<HTMLButtonElement>("#" + id);
export const input = (selector: string) => get<HTMLInputElement>(selector);
export const select = (selector: string) => get<HTMLSelectElement>(selector);
export const form = (id: string) => get<HTMLFormElement>("#" + id);

export function submit(id: string, send: (event: SubmitEvent) => void | Promise<unknown>) {
  form(id).onsubmit = event => {
    event.preventDefault();
    return send(event);
  };
}

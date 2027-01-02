// How one screen turns into another. A detail that both screens show slides from its old place to its new one, and the rest
// of the page changes around it. The new screen is really there from the first frame, so nothing waits for the movement.
import { flushSync } from "react-dom";

export const takes = 420;
/** How far along a move is, both from 0 to 1. It sets off softly enough to follow with the eye, then settles. */
export const glide = (part: number) => 1 - (1 - part) ** 4 * (1 + 4 * part);
export const easing = `linear(${Array.from({ length: 33 }, (_, i) => glide(i / 32).toFixed(4)).join()})`;
export const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Names a detail. When the next screen shows one with the same name, it slides there. */
export const shared = (...name: (string | number)[]) => ({ "data-shared": name.join("/") });

const panels = ".home > section, .rail, .sidebar, .timeline, .diagram, .file-view, .asset-screen > section";
const scrollers = ".scroll, .lanes-frame, .diagram, .contents";
const all = (what: string, where: ParentNode = document) => [...where.querySelectorAll<HTMLElement>(what)];

type Place = { element: HTMLElement; outer: DOMRect; /** Around the text itself. */ inner: DOMRect; size: number; color: string; backgroundColor: string };
/** A line of text or a picture scales. Something with parts, a button or a chart changes its width and height instead. */
const plain = (element: Element) => !element.childElementCount && !element.matches("button");
function placeOf(element: HTMLElement): Place {
  const outer = element.getBoundingClientRect(), { fontSize, color, backgroundColor } = getComputedStyle(element);
  if (!plain(element) || element.matches("img")) return { element, outer, inner: outer, size: outer.width, color, backgroundColor };
  const text = document.createRange();
  text.selectNodeContents(element);
  return { element, outer, inner: text.getBoundingClientRect(), size: parseFloat(fontSize) * (outer.width / element.offsetWidth), color, backgroundColor };
}
/** Where every named detail is that can be seen now. The first one counts when a screen shows it twice. */
function survey(where?: ParentNode) {
  const found = new Map<string, Place>();
  for (const element of all("[data-shared]", where)) {
    const name = element.dataset.shared!;
    if (found.has(name) || !where && element.closest("[inert]")) continue;
    const { x, y, width, height } = element.getBoundingClientRect();
    const frame = element.closest(scrollers)?.getBoundingClientRect(), middle = y + height / 2;
    if (width && (!frame || middle > frame.top && middle < frame.bottom && x < frame.right && x + width > frame.left)) found.set(name, placeOf(element));
  }
  return found;
}

const looks = ["fontSize", "fontWeight", "fontStretch", "lineHeight", "color", "backgroundColor", "textAlign", "whiteSpace", "textShadow", "objectFit", "padding"] as const;
/** A copy of the new detail travels above everything, so no panel can cut it off. The real one waits unseen where it lands. */
function fly(air: Element, from: Place, { element, outer, inner, size, color, backgroundColor }: Place) {
  const [x, y] = [from.inner.x - inner.x, from.inner.y - inner.y];
  if (Math.abs(x) + Math.abs(y) + Math.abs(from.size - size) < 1) return;
  const timing = { duration: takes, easing };
  // Parts with a name of their own travel by themselves.
  const clone = element.cloneNode(!element.querySelector("[data-shared]"));
  let copy: HTMLElement | SVGSVGElement;
  if (element instanceof SVGGraphicsElement) {
    const box = element.getBBox(), chart = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    chart.setAttribute("viewBox", [box.x, box.y, box.width, box.height].join(" "));
    chart.setAttribute("preserveAspectRatio", "none");
    chart.append(clone);
    chart.dataset.shared = element.dataset.shared;
    copy = chart;
  } else {
    if (!(clone instanceof HTMLElement)) return;
    copy = clone;
    const now = getComputedStyle(element);
    for (const look of looks) copy.style[look] = now[look];
  }
  Object.assign(copy.style, { left: outer.x + "px", top: outer.y + "px", width: outer.width + "px", height: outer.height + "px", transformOrigin: `${inner.x - outer.x}px ${inner.y - outer.y}px` });
  air.append(copy);
  const sized = !plain(element);
  copy.animate({ transform: [`translate(${x}px, ${y}px) scale(${sized ? 1 : from.size / size})`, "none"] }, timing).onfinish = () => copy.remove();
  if (from.color !== color || from.backgroundColor !== backgroundColor) copy.animate({ color: [from.color, color], backgroundColor: [from.backgroundColor, backgroundColor] }, timing);
  if (sized) copy.animate({ width: [from.outer.width + "px", outer.width + "px"], height: [from.outer.height + "px", outer.height + "px"] }, timing);
  element.animate({ opacity: [0, 0] }, takes);
}

/** Makes the change, then moves the page from how it looked to how it looks now. */
export function restructure(change: () => void) {
  const behind = document.querySelector(".behind"), air = document.querySelector(".air");
  if (still() || !behind || !air) return flushSync(change);
  const from = new Map([...survey(), ...survey(air)]); // Something still on its way sets off again from where it is.
  const old = all(panels).filter(panel => panel.checkVisibility({ visibilityProperty: true })).map(panel => ({
    panel, box: panel.getBoundingClientRect(), opacity: getComputedStyle(panel).opacity,
    scrolled: all(scrollers, panel).filter(s => s.scrollTop).map(s => [s, s.scrollTop] as const),
  }));
  const top = behind.getBoundingClientRect().top;
  flushSync(change);
  const to = survey(), fresh = all(panels).filter(panel => !old.some(o => o.panel === panel));

  air.replaceChildren();
  for (const [name, place] of to) if (from.has(name)) fly(air, from.get(name)!, place);
  // The old panels stay behind the new screen until it covers them. What the new one also shows has already left them.
  for (const { panel, box, opacity, scrolled } of old) {
    if (panel.isConnected) continue;
    for (const [name, { element }] of from) if (to.has(name) && panel.contains(element)) element.style.visibility = "hidden";
    Object.assign(panel.style, { left: box.x + "px", top: box.y - top + "px", width: box.width + "px", height: box.height + "px", opacity });
    panel.classList.remove("hole"); // The map shows through the new screen's one now.
    behind.append(panel);
    for (const [scroller, by] of scrolled) scroller.scrollTop = by;
    for (const part of panel.children) part.animate({ opacity: 0 }, { duration: 130, fill: "forwards" });
    setTimeout(() => panel.remove(), takes);
  }
  for (const panel of fresh) panel.animate({ opacity: [0, 1] }, { duration: 260, easing: "ease-out" });
}

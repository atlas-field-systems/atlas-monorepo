import { Search } from "lucide-react";
import { desk, useEvents, useNow, usePicture } from "./core";
import { clock, span, zulu } from "./format";
import { useUi } from "./ui";
import { timeOf } from "./work";

export function Bar() {
  const { assets, status, staleSince } = usePicture();
  const events = useEvents();
  const now = useNow();
  const lost = assets.filter(a => a.contact.status === "no").length;
  return (
    <header className="bar" data-status={status}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1 15 15 8 11.5 1 15Z" /></svg>
      <h1>Atlas</h1>
      {events[0] && <span>Run <b>{span(now - timeOf(events[0]))}</b></span>}
      {desk.mode === "open" && <span data-tone="warn">Open Run, no sign-in</span>}
      <button className="find" onClick={() => useUi.setState({ palette: true })}><Search /><span>Find</span><kbd>{/Mac/.test(navigator.userAgent) ? "⌘K" : "Ctrl K"}</kbd></button>
      <span><b>{assets.length - lost}</b> of {assets.length} in contact</span>
      {status === "live" ? <span>Core <b>live</b></span> : <span data-tone="bad">Core lost {span(now - (staleSince ?? now))} ago. Last picture shown.</span>}
      <time>{clock(now)}</time>
      <time>{zulu(now)}</time>
    </header>
  );
}

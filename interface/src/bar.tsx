import { ChevronRight, Search } from "lucide-react";
import { desk, useAsset, useNow, usePicture } from "./core";
import { clock, span, zoneName, zulu } from "./format";
import { To } from "./home";
import { shared } from "./moves";
import { screenName, useUi } from "./ui";

export function Bar() {
  const { status, staleSince } = usePicture();
  const now = useNow();
  const { screen, selected } = useUi();
  const asset = useAsset(selected?.id);
  const here = screen === "asset" ? asset?.name : screenName[screen];
  return (
    <header className="bar" data-status={status}>
      <To screen="home" className="logo" title="Home">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1 15 15 8 11.5 1 15Z" /></svg>
        <h1>Atlas</h1>
      </To>
      {screen !== "home" && <h2 key={screen}><ChevronRight /><span {...shared("title", here ?? "")}>{here}</span></h2>}
      {desk.mode === "open" && <span data-tone="warn">Open Run, no sign-in</span>}
      <button className="find" onClick={() => useUi.setState({ palette: true })}><Search /><span>Find</span><kbd>{/Mac/.test(navigator.userAgent) ? "⌘K" : "Ctrl K"}</kbd></button>
      {status === "live" ? <span>Core <b>live</b></span>
        : status === "closed" ? <span data-tone="bad">Core ended this connection. <button className="text-button" onClick={() => location.reload()}>Connect again</button></span>
        : <span data-tone="bad">Core lost {span(now - (staleSince ?? now))} ago. Last picture shown.</span>}
      <time title="Local time where the map is">{clock(now)} <span>{zoneName(now)}</span></time>
      <time title="UTC">{zulu(now)}</time>
    </header>
  );
}

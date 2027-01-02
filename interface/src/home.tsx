// The first screen. A live piece of every other screen, one click away from the whole of it.
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { usePicture } from "./core";
import { Board } from "./diagram";
import { shared } from "./moves";
import { AssetTab } from "./panels/assets";
import { FileTab, useFiles } from "./panels/files";
import { useSystemFeed } from "./system";
import { useUi, type Screen } from "./ui";

/** A link to another screen. It also opens in a tab of its own, like any link. */
export function To({ screen, ...rest }: { screen: Exclude<Screen, "asset">; className?: string; title?: string; children: ReactNode }) {
  return <a href={screen === "home" ? "/" : "#" + screen} {...rest} onClick={e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    useUi.getState().go(screen);
  }} />;
}

export function Home() {
  const assets = usePicture(p => p.assets);
  const files = useFiles();
  useSystemFeed(true);
  return (
    <div className="home">
      <section className="home-map hole"><To screen="map" className="door"><h2><span {...shared("title/Map")}>Map</span><ChevronRight /></h2></To></section>
      <section className="home-system"><To screen="system" className="door"><h2><span {...shared("title/System")}>System</span><ChevronRight /></h2></To><Board brief /></section>
      <section className="home-files">
        <h2><To screen="files"><span {...shared("title/Files")}>Files</span><ChevronRight /></To></h2>
        <div>{files.slice(0, 2).map(({ file, sender }) => <FileTab key={file.id} file={file} sender={sender} />)}</div>
      </section>
      <section className="home-assets">
        <h2 {...shared("title/Assets")}>Assets</h2>
        <div>{assets.toSorted((a, b) => a.name.localeCompare(b.name)).map(asset => <AssetTab key={asset.id} asset={asset} />)}</div>
      </section>
    </div>
  );
}

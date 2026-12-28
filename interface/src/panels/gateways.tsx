import { useNow, usePicture } from "../core";
import { age } from "../format";
import { assetSymbol, symbolUrl } from "../map/symbols";
import { useUi } from "../ui";

export function Gateways() {
  const { gateways, assets } = usePicture();
  const now = useNow();
  return (
    <>
      <header className="panel-head"><h2>Gateways</h2></header>
      <div className="scroll">
        {gateways.map(gateway => {
          const link = "fieldlink" in gateway ? gateway.fieldlink : undefined;
          const own = assets.filter(a => (gateway.assetIds as string[]).includes(a.id));
          return (
            <section key={gateway.id}>
              <h3>{gateway.name}</h3>
              <dl className="facts">
                <dt>Core contact</dt>
                <dd data-tone={gateway.contact.status === "yes" ? undefined : "bad"}>
                  {gateway.contact.status === "yes" ? "Connected" : "Lost"}{gateway.contact.lastContactAt && ", " + age(now - Date.parse(gateway.contact.lastContactAt)) + " ago"}
                </dd>
                <dt>Health</dt><dd data-tone={gateway.health === "healthy" ? undefined : "warn"} className="cap">{gateway.health ?? "Not reported"}</dd>
                {link && <><dt>Fieldlink</dt><dd>{link.type.toUpperCase()}</dd></>}
                {link && Object.values(link.diagnostics).map(d => <div key={d.description}><dt>{d.description}</dt><dd>{String(d.value)} {d.unit}</dd></div>)}
              </dl>
              {own.map(asset => (
                <button className="row link-row" key={asset.id} onClick={() => useUi.getState().select({ type: "asset", id: asset.id }, true)}>
                  <img src={symbolUrl(assetSymbol(asset).sidc)} alt="" />
                  <b>{asset.name}</b>
                  <span className="end" data-tone={asset.contact.status === "no" ? "bad" : undefined}>{asset.contact.status === "no" ? "No contact" : "In contact"}</span>
                </button>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}

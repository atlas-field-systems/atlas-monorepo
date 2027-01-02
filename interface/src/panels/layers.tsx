import { keys } from "../keys";
import { layerNames, useUi } from "../ui";

export function Layers() {
  const layers = useUi(u => u.layers);
  return (
    <>
      <header className="panel-head"><h2>Layers</h2></header>
      <div className="scroll">
        {keys(layerNames).map(layer => (
          <label className="row check-row" key={layer}>
            <span>{layerNames[layer]}</span>
            <input type="checkbox" checked={layers[layer]} onChange={e => useUi.setState({ layers: { ...layers, [layer]: e.target.checked } })} />
          </label>
        ))}
      </div>
    </>
  );
}

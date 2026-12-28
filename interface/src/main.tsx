import "@fontsource-variable/archivo/wdth.css";
import { createRoot } from "react-dom/client";
import "./styles.css";

// The app reads Core's picture from its first render, so join before loading it.
const { App } = await import("./app");
createRoot(document.getElementById("app")!).render(<App />);

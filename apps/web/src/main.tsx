import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// The one token set both client surfaces read (docs/design/assets/README.md). Imported from
// where it is maintained rather than copied, so the console cannot drift from it.
import "../../../docs/design/assets/tokens.css";
// Self-hosted type, only the weights the design names (responder-console.md section 6.4).
import "@fontsource/atkinson-hyperlegible/400.css";
import "@fontsource/atkinson-hyperlegible/700.css";
import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./app.css";
import { App } from "./App";

const root = document.getElementById("root");
if (!root) {
  throw new Error("index.html has no #root element to mount the console into");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

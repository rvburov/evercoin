import React from "react";
import { createRoot } from "react-dom/client";
import "./fonts.css";
import "./tokens.css";
import "./style.css";
import Root from "./Root";
import { startPwa } from "./pwa";
import { watchTopColor } from "./topColor";
import { lockViewport, lockZoom } from "./zoom";

startPwa();
watchTopColor();
lockZoom();
lockViewport();

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);

import React from "react";
import { createRoot } from "react-dom/client";
import "./fonts.css";
import "./style.css";
import Root from "./Root";
import { startPwa } from "./pwa";
import { watchTopColor } from "./topColor";
import { lockZoom } from "./zoom";

startPwa();
watchTopColor();
lockZoom();

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);

import React from "react";
import { createRoot } from "react-dom/client";
import "./fonts.css";
import "./tokens.css";
import "./style.css";
import Root from "./Root";
import { loadStyles } from "./boot";
import { startOpenFrom } from "./openFrom";
import { startPwa } from "./pwa";
import { watchTopColor } from "./topColor";
import { lockViewport, lockZoom } from "./zoom";

startPwa();
startOpenFrom();
lockZoom();

// Стили приложения грузятся, пока виден экран загрузки (src/boot.ts):
// приложение рисуем, когда они на месте, — иначе размеры первого кадра неверны
void loadStyles().then(() => {
  watchTopColor();
  lockViewport();
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <Root />
    </React.StrictMode>,
  );
});

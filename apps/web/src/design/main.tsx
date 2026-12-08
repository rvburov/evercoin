import React from "react";
import { createRoot } from "react-dom/client";
import "../fonts.css";
import "../tokens.css";
import "../style.css";
import "./design.css";
import Design from "./Design";
import { setLanguage } from "../i18n";

// Витрина — на русском, как согласованные экраны
setLanguage("ru");

createRoot(document.getElementById("design")!).render(
  <React.StrictMode>
    <Design />
  </React.StrictMode>,
);

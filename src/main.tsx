import React from "react";
import ReactDOM from "react-dom/client";
import Pill from "./Pill";
import SettingsApp from "./Settings";
import "./styles.css";

const isPill = window.location.hash === "#pill";
document.body.classList.add(isPill ? "pill-body" : "settings-body");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{isPill ? <Pill /> : <SettingsApp />}</React.StrictMode>,
);

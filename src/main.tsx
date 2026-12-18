import React from "react";
import ReactDOM from "react-dom/client";
import Pill from "./Pill";
import SettingsApp from "./Settings";
import "./styles.css";

const isPill = window.location.hash === "#pill";
document.body.classList.add(isPill ? "pill-body" : "settings-body");

// If anything fails while drawing, show the error instead of a blank white window.
class Boundary extends React.Component<{ children: React.ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { error: String(e instanceof Error ? e.message : e) };
  }
  render() {
    if (this.state.error) {
      return isPill ? null : (
        <div style={{ font: "14px system-ui, sans-serif", padding: 24, color: "#333" }}>
          <p style={{ fontWeight: 600 }}>Volopay Voice hit a problem showing this window.</p>
          <p>Close it from the tray icon and open it again. If it keeps happening, send this to support:</p>
          <pre style={{ whiteSpace: "pre-wrap", color: "#b00" }}>{this.state.error}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Boundary>{isPill ? <Pill /> : <SettingsApp />}</Boundary>
  </React.StrictMode>,
);

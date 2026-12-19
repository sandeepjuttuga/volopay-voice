import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { PillState } from "./types";

function Close({ seconds, label }: { seconds?: number; label: string }) {
  return (
    <button className="pill-x" aria-label={label} onClick={() => invoke("cancel_dictation")}>
      {seconds && (
        <svg className="ring" viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="16" style={{ animationDuration: `${seconds}s` }} />
        </svg>
      )}
      <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M18 6 6 18M6 6l12 12" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
    </button>
  );
}

export default function Pill() {
  const [pill, setPill] = useState<PillState>({ state: "hidden" });
  const [seconds, setSeconds] = useState(0);
  const [top, setTop] = useState(false);
  const startedAt = useRef<number>(0);

  useEffect(() => {
    const offState = listen<PillState>("pill-state", (e) => {
      setPill((prev) => {
        if (e.payload.state === "listening" && prev.state !== "listening") {
          startedAt.current = Date.now();
          setSeconds(0);
        }
        return e.payload;
      });
    });
    const offLevel = listen<number>("pill-level", () => {});
    invoke<{ pill_position: string }>("get_settings").then((s) => setTop(s.pill_position === "top"), () => {});
    const offSettings = listen("settings-changed", () =>
      invoke<{ pill_position: string }>("get_settings").then((s) => setTop(s.pill_position === "top"), () => {}),
    );
    return () => {
      offState.then((f) => f());
      offLevel.then((f) => f());
      offSettings.then((f) => f());
    };
  }, []);

  useEffect(() => {
    if (pill.state !== "listening") return;
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt.current) / 1000)), 250);
    return () => clearInterval(t);
  }, [pill.state]);

  if (pill.state === "hidden") return null;
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <div className={top ? "pill-wrap top" : "pill-wrap"}>
      <div className="pill-bar" role="status" aria-live="polite" key={pill.state}>
        {pill.state === "listening" && (
          <>
            <span className="rec" />
            <span className="pill-label">{pill.command ? "Editing" : "Listening"}</span>
            <span className="pill-time">{time}</span>
            <Close label="Cancel" />
          </>
        )}
        {pill.state === "processing" && (
          <>
            <span className="spin" aria-hidden="true" />
            <span className="pill-label">Processing</span>
          </>
        )}
        {pill.state === "done" && (
          <>
            <svg className="pill-ok" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="10" fill="currentColor" />
              <path d="m7.5 12.5 3 3 6-6.5" fill="none" stroke="#0b0b0f" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="pill-label">{pill.words} {pill.words === 1 ? "word" : "words"}</span>
            <span className="pill-time">{(pill.ms / 1000).toFixed(1)}s</span>
            <Close label="Close" seconds={3.5} />
          </>
        )}
        {pill.state === "problem" && (
          <>
            <svg className="pill-err" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M12 7.5v5.5M12 16.5h.01" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            </svg>
            <span className="pill-label pill-msg">{pill.message}</span>
            <Close label="Close" seconds={6} />
          </>
        )}
      </div>
    </div>
  );
}

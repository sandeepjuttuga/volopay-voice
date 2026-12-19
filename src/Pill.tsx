import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { PillState } from "./types";

const BARS = 30;

/** A close button with a ring that runs down until the card hides itself. */
function Close({ seconds, label }: { seconds?: number; label: string }) {
  return (
    <button className="toast-x" aria-label={label} onClick={() => invoke("cancel_dictation")}>
      {seconds && (
        <svg className="ring" viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="16" style={{ animationDuration: `${seconds}s` }} />
        </svg>
      )}
      <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M18 6 6 18M6 6l12 12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    </button>
  );
}

export default function Pill() {
  const [pill, setPill] = useState<PillState>({ state: "hidden" });
  const [levels, setLevels] = useState<number[]>(Array(BARS).fill(0.08));
  const [seconds, setSeconds] = useState(0);
  const [top, setTop] = useState(false);
  const startedAt = useRef<number>(0);
  const lastMode = useRef<string | null>(null);

  useEffect(() => {
    const offState = listen<PillState>("pill-state", (e) => {
      setPill((prev) => {
        if (e.payload.state === "listening") {
          if (prev.state !== "listening") {
            startedAt.current = Date.now();
            setSeconds(0);
            setLevels(Array(BARS).fill(0.08));
          }
          lastMode.current = e.payload.command ? null : e.payload.mode;
        }
        return e.payload;
      });
    });
    const offLevel = listen<number>("pill-level", (e) => {
      const v = Math.min(1, (e.payload / 1000) * 3);
      setLevels((prev) => [...prev.slice(1), Math.max(0.08, v)]);
    });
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
    <div className={top ? "toast-wrap top" : "toast-wrap"}>
      <div className="toast" role="status" aria-live="polite" key={pill.state}>
        {pill.state === "listening" && (
          <>
            <div className="toast-head">
              <span className="rec" />
              <span className="toast-title">{pill.command ? "Listening for your edit" : "Listening"}</span>
              <span className="toast-meta">{time}</span>
              <Close label="Cancel" />
            </div>
            <div className="toast-body wave-row">
              <span className="wave" aria-hidden="true">
                {levels.map((l, i) => (
                  <span key={i} style={{ height: `${3 + l * 22}px` }} />
                ))}
              </span>
              {pill.command ? <span className="chip edit">Edit selection</span> : pill.mode ? <span className="chip">{pill.mode}</span> : null}
            </div>
          </>
        )}
        {pill.state === "processing" && (
          <>
            <div className="toast-head">
              <span className="spin" aria-hidden="true" />
              <span className="toast-title">Writing it up</span>
            </div>
            <div className="toast-body muted">
              {lastMode.current ? `Cleaning up your words for ${lastMode.current}…` : "Cleaning up your words…"}
            </div>
          </>
        )}
        {pill.state === "done" && (
          <>
            <div className="toast-head">
              <svg className="badge ok" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="10" fill="currentColor" />
                <path d="m7.5 12.5 3 3 6-6.5" fill="none" stroke="#0b0b0f" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="toast-title">Typed {pill.words} {pill.words === 1 ? "word" : "words"}</span>
              <span className="toast-meta">{(pill.ms / 1000).toFixed(1)}s</span>
              <Close label="Close" seconds={3.5} />
            </div>
            <div className="toast-body muted clamp">{pill.preview}</div>
          </>
        )}
        {pill.state === "problem" && (
          <>
            <div className="toast-head">
              <svg className="badge bad" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" strokeWidth="2" />
                <path d="M12 7.5v5.5M12 16.5h.01" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
              </svg>
              <span className="toast-title">That didn't go through</span>
              <Close label="Close" seconds={6} />
            </div>
            <div className="toast-body muted problem-row">
              <span className="clamp">{pill.message}</span>
              {/sign in|settings|microphone/i.test(pill.message) && (
                <button className="toast-btn" onClick={() => invoke("open_yap")}>
                  Open Yap
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { PillState } from "./types";

const BARS = 9;

export default function Pill() {
  const [pill, setPill] = useState<PillState>({ state: "hidden" });
  const [levels, setLevels] = useState<number[]>(Array(BARS).fill(0.1));
  const [seconds, setSeconds] = useState(0);
  const startedAt = useRef<number>(0);

  useEffect(() => {
    const offState = listen<PillState>("pill-state", (e) => {
      setPill(e.payload);
      if (e.payload.state === "listening") {
        startedAt.current = Date.now();
        setSeconds(0);
      }
    });
    const offLevel = listen<number>("pill-level", (e) => {
      const v = Math.min(1, (e.payload / 1000) * 3);
      setLevels((prev) => [...prev.slice(1), Math.max(0.1, v)]);
    });
    return () => {
      offState.then((f) => f());
      offLevel.then((f) => f());
    };
  }, []);

  useEffect(() => {
    if (pill.state !== "listening") return;
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt.current) / 1000)), 250);
    return () => clearInterval(t);
  }, [pill.state]);

  if (pill.state === "hidden") return null;

  return (
    <div className="pill" role="status" aria-live="polite">
      {pill.state === "listening" && (
        <>
          <span className="dot dot-rec" />
          <span className="bars" aria-hidden="true">
            {levels.map((l, i) => (
              <span key={i} style={{ height: `${4 + l * 18}px` }} />
            ))}
          </span>
          <span className="time">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
          <span className="hint">{pill.command ? "Say what to change" : pill.mode ? `${pill.mode} mode` : "Esc to cancel"}</span>
        </>
      )}
      {pill.state === "processing" && (
        <>
          <span className="dots" aria-hidden="true">
            <span /> <span /> <span />
          </span>
          <span>Writing it up…</span>
        </>
      )}
      {pill.state === "done" && (
        <>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 8.5l3 3 7-7" fill="none" stroke="#6EE7B7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>
            Pasted · {pill.words} words · {(pill.ms / 1000).toFixed(1)} s
          </span>
        </>
      )}
      {pill.state === "problem" && (
        <>
          <span className="dot dot-warn" />
          <span className="problem">{pill.message}</span>
        </>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { PillState } from "./types";

const BARS = 11;

export default function Pill() {
  const [pill, setPill] = useState<PillState>({ state: "hidden" });
  const [levels, setLevels] = useState<number[]>(Array(BARS).fill(0.12));
  const [seconds, setSeconds] = useState(0);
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
    const offLevel = listen<number>("pill-level", (e) => {
      const v = Math.min(1, (e.payload / 1000) * 3);
      setLevels((prev) => [...prev.slice(1), Math.max(0.12, v)]);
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
    <div className={pill.state === "listening" ? "pill" : "pill compact"} role="status" aria-live="polite">
      {pill.state === "listening" && (
        <>
          <span className="rec" />
          <span className="eq" aria-hidden="true">
            {levels.map((l, i) => {
              // Taller in the middle, like a voice wave.
              const shape = 1 - Math.abs(i - (BARS - 1) / 2) / BARS;
              return <span key={i} style={{ height: `${4 + l * 20 * shape}px` }} />;
            })}
          </span>
          <span className="time">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
          {pill.command ? <span className="chip edit">Edit selection</span> : pill.mode ? <span className="chip">{pill.mode}</span> : null}
          <button className="pill-x" aria-label="Cancel" onClick={() => invoke("cancel_dictation")}>
            <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            </svg>
          </button>
        </>
      )}
      {pill.state === "processing" && (
        <>
          <span className="dots" aria-hidden="true">
            <span /> <span /> <span />
          </span>
          <span>Writing…</span>
        </>
      )}
      {pill.state === "done" && (
        <>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 8.5l3 3 7-7" fill="none" stroke="#6EE7B7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>
            {pill.words} words · {(pill.ms / 1000).toFixed(1)}s
          </span>
        </>
      )}
      {pill.state === "problem" && (
        <>
          <span className="rec" style={{ background: "#fbbf24", boxShadow: "0 0 0 4px rgba(251,191,36,.2)" }} />
          <span className="problem">{pill.message}</span>
        </>
      )}
    </div>
  );
}

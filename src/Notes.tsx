import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "./icons";
import type { NoteItem } from "./types";

function fmtDuration(s: number) {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
}

export default function Notes() {
  const [items, setItems] = useState<NoteItem[]>([]);
  const [noting, setNoting] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [meetingApp, setMeetingApp] = useState<string | null>(null);

  const load = () => {
    invoke<NoteItem[]>("get_notes").then(setItems);
    invoke<boolean>("is_noting").then(setNoting);
  };

  useEffect(() => {
    load();
    const off1 = listen("notes-changed", load);
    const off2 = listen<boolean>("note-state", (e) => setNoting(e.payload));
    const off3 = listen<string>("meeting-detected", (e) => setMeetingApp(e.payload));
    const off4 = listen("meeting-ended", () => setMeetingApp(null));
    return () => {
      off1.then((f) => f());
      off2.then((f) => f());
      off3.then((f) => f());
      off4.then((f) => f());
    };
  }, []);

  const toggle = () => {
    if (noting) invoke("stop_note_cmd");
    else invoke("start_note_cmd");
  };

  const del = (id: string) => {
    invoke("delete_note", { id }).then(load);
  };

  const needle = q.trim().toLowerCase();
  const shown = items.filter(
    (n) =>
      !needle ||
      n.transcript.toLowerCase().includes(needle) ||
      (n.summary || "").toLowerCase().includes(needle) ||
      n.app.toLowerCase().includes(needle),
  );

  return (
    <div className="page">
      <div className="head">
        <div>
          <h1>Notes</h1>
          <p className="sub">
            Record a meeting or conversation and get an AI summary with key
            decisions and action items.
          </p>
        </div>
        <button
          className={noting ? "btn note-stop" : "btn primary"}
          onClick={toggle}
        >
          <Icon name={noting ? "square" : "mic"} size={15} />
          {noting ? "Stop recording" : "Start recording"}
        </button>
      </div>

      {meetingApp && !noting && (
        <div className="meeting-prompt">
          <Icon name="zap" size={16} />
          <span>{meetingApp} meeting detected. Start recording?</span>
          <button className="btn primary small" onClick={() => { invoke("start_note_cmd"); setMeetingApp(null); }}>
            Record
          </button>
          <button className="btn small" onClick={() => { invoke("dismiss_meeting"); setMeetingApp(null); }}>
            Dismiss
          </button>
        </div>
      )}

      {noting && (
        <div className="note-recording-banner">
          <span className="rec" />
          <span>Recording mic + system audio… Press F9 or click Stop to finish.</span>
        </div>
      )}

      {items.length > 0 && (
        <input
          className="search"
          type="search"
          placeholder="Search your notes"
          aria-label="Search notes"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      )}

      {items.length === 0 && !noting && (
        <div className="card empty">
          No notes yet. Click Start recording or press F9 during a meeting.
        </div>
      )}
      {items.length > 0 && shown.length === 0 && (
        <div className="card empty">No notes match "{q}".</div>
      )}

      <ul className="notes-list">
        {shown.map((n) => {
          const open = expanded === n.id;
          return (
            <li key={n.id}>
              <div className="note-card">
                <button
                  className="note-header"
                  onClick={() => setExpanded(open ? null : n.id)}
                  aria-expanded={open}
                >
                  <div className="note-meta-left">
                    <Icon name="mic" size={16} />
                    <span className="note-date">
                      {new Date(n.started_at).toLocaleString(undefined, {
                        day: "numeric",
                        month: "short",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </span>
                    <span className="note-dur">{fmtDuration(n.duration_secs)}</span>
                    {n.app && <span className="note-app">{n.app}</span>}
                    {n.has_system_audio && <span className="note-badge">mic + system</span>}
                  </div>
                  <div className="note-meta-right">
                    <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
                  </div>
                </button>
                {open && (
                  <div className="note-body">
                    {n.summary && (
                      <div className="note-section">
                        <h3>Summary</h3>
                        <div
                          className="note-summary"
                          dangerouslySetInnerHTML={{
                            __html: n.summary
                              .replace(/^## /gm, "<strong>")
                              .replace(/\n(?=<strong>)/g, "</strong>\n")
                              .replace(/\n- /g, "\n• ")
                              .replace(/\n/g, "<br/>"),
                          }}
                        />
                      </div>
                    )}
                    <div className="note-section">
                      <h3>Transcript</h3>
                      <p className="note-transcript">{n.transcript}</p>
                    </div>
                    <div className="note-actions">
                      <button
                        className="btn small"
                        onClick={() =>
                          navigator.clipboard.writeText(
                            (n.summary ? n.summary + "\n\n---\n\n" : "") +
                              n.transcript,
                          )
                        }
                      >
                        <Icon name="copy" size={14} />
                        Copy all
                      </button>
                      <button
                        className="iconbtn danger"
                        aria-label="Delete note"
                        onClick={() => del(n.id)}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

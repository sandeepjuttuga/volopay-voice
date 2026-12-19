import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "./icons";
import { ACTIONS, DEFAULT_SHORTCUTS, PTT_PRESETS, checkCombo, savedWarnings, sameCombo, type Check } from "./shortcutRules";
import { keyLabel, type Combo, type Settings, type ShortcutAction, type Shortcuts } from "./types";

type Recording = { action: ShortcutAction; replacing?: Combo };
type Pending = { action: ShortcutAction; combo: Combo; replacing?: Combo; check: NonNullable<Check> };

export function Keys({ combo }: { combo: Combo }) {
  return (
    <span className="keys">
      {combo.map((k) => (
        <kbd key={k} className="key">
          {keyLabel(k)}
        </kbd>
      ))}
    </span>
  );
}

export default function ShortcutsPage({ settings: s, save }: { settings: Settings; save: (s: Settings) => void }) {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const rec = useRef<Recording | null>(null);
  rec.current = recording;
  const sc = s.shortcuts;
  const scRef = useRef(sc);
  scRef.current = sc;
  const saveRef = useRef(save);
  saveRef.current = save;
  const settingsRef = useRef(s);
  settingsRef.current = s;

  const apply = (next: Shortcuts) => save({ ...s, shortcuts: next });

  const put = (action: ShortcutAction, combo: Combo, replacing?: Combo) => {
    const list = sc[action];
    const next = replacing ? list.map((c) => (sameCombo(c, replacing) ? combo : c)) : [...list, combo];
    apply({ ...sc, [action]: next });
  };

  // The app records the keys itself (Win and mouse buttons never reach this window),
  // then sends them back here. Subscribe once to avoid losing events during re-renders.
  useEffect(() => {
    const off = listen<Combo | null>("shortcut-captured", (e) => {
      const r = rec.current;
      setRecording(null);
      if (!r || !e.payload) return;
      const curSc = scRef.current;
      const check = checkCombo(e.payload, r.action, curSc, r.replacing);
      if (!check) {
        const list = curSc[r.action];
        const next = r.replacing ? list.map((c) => (sameCombo(c, r.replacing!) ? e.payload! : c)) : [...list, e.payload];
        saveRef.current({ ...settingsRef.current, shortcuts: { ...curSc, [r.action]: next } });
      } else {
        setPending({ action: r.action, combo: e.payload, replacing: r.replacing, check });
      }
    });
    return () => {
      off.then((f) => f());
    };
  }, []);

  // While recording, keep keys from also doing things in this window (Alt menus, Tab focus).
  useEffect(() => {
    if (!recording) return;
    const stop = (e: KeyboardEvent) => e.preventDefault();
    window.addEventListener("keydown", stop, true);
    return () => window.removeEventListener("keydown", stop, true);
  }, [recording]);

  useEffect(() => () => void invoke("stop_shortcut_capture"), []);

  const startRecording = (action: ShortcutAction, replacing?: Combo) => {
    setPending(null);
    setRecording({ action, replacing });
    invoke("start_shortcut_capture");
  };
  const cancelRecording = () => {
    setRecording(null);
    invoke("stop_shortcut_capture");
  };

  const remove = (action: ShortcutAction, combo: Combo) => {
    const left = sc[action].filter((c) => !sameCombo(c, combo));
    apply({ ...sc, [action]: left });
  };

  const isDefault = JSON.stringify(sc) === JSON.stringify(DEFAULT_SHORTCUTS);

  // Key tester: shows which keys Yap notices, so you can see a shortcut working.
  const [seen, setSeen] = useState<{ keys: string[]; action: string | null }>({ keys: [], action: null });
  const [lastAction, setLastAction] = useState<string | null>(null);
  const [listenerError, setListenerError] = useState<string | null>(null);
  useEffect(() => {
    invoke<string | null>("set_key_test", { on: true }).then((e) => setListenerError(e ?? null), () => {});
    const off1 = listen<{ keys: string[]; action: string | null }>("keys-seen", (e) => {
      setSeen(e.payload);
      if (e.payload.action) setLastAction(e.payload.action);
    });
    const off2 = listen<string>("listener-failed", (e) => setListenerError(e.payload));
    return () => {
      invoke("set_key_test", { on: false });
      off1.then((f) => f());
      off2.then((f) => f());
    };
  }, []);
  const ACTION_TEXT: Record<string, string> = {
    Start: "Started listening",
    StartCommand: "Started an edit by voice",
    MakeCommand: "Switched to edit by voice",
    Finish: "Finished, typing it now",
    Cancel: "Cancelled",
    PasteLast: "Pasted your last dictation",
  };

  return (
    <div className="page">
      <div className="head">
        <div>
          <h1>Shortcuts</h1>
          <p className="sub">Pick any keys, key combos or mouse buttons. Click the pencil and press what you want.</p>
        </div>
        <button className="btn" disabled={isDefault} onClick={() => { setPending(null); apply(DEFAULT_SHORTCUTS); }}>
          <Icon name="rotate" size={15} />
          Reset to default
        </button>
      </div>

      {listenerError && (
        <div className="banner error" role="alert" style={{ maxWidth: "none" }}>
          <Icon name="alert" size={16} />
          <div>Yap can't read your keyboard ({listenerError}). Quit Yap from the tray and open it again. If you run apps as administrator, run Yap that way too.</div>
        </div>
      )}

      <div className="card tester">
        <div>
          <div className="row-label">Try it here</div>
          <div className="row-hint">Press any shortcut. If the keys light up, Yap hears them.</div>
        </div>
        <div className="tester-keys" aria-live="polite">
          {seen.keys.length ? <Keys combo={seen.keys} /> : <span className="faint small">Waiting for keys…</span>}
        </div>
        <div className={lastAction ? "tester-action on" : "tester-action"}>
          {lastAction ? ACTION_TEXT[lastAction] ?? lastAction : "Nothing yet"}
        </div>
      </div>

      <div className="card">
        <div className="row-label">Quick pick for push to talk</div>
        <div className="presets">
          {PTT_PRESETS.map((p) => {
            const on = sc.push_to_talk.length === 1 && sameCombo(sc.push_to_talk[0], p.combo);
            return (
              <button
                key={p.combo.join("+")}
                className={on ? "preset on" : "preset"}
                aria-pressed={on}
                onClick={() => {
                  const check = checkCombo(p.combo, "push_to_talk", { ...sc, push_to_talk: [] });
                  if (check?.level === "error") setPending({ action: "push_to_talk", combo: p.combo, check });
                  else apply({ ...sc, push_to_talk: [p.combo] });
                }}
              >
                <Keys combo={p.combo} />
                <span className="preset-note">{p.note}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="card flush">
        {ACTIONS.map((a) => {
          const list = sc[a.id];
          const isRec = recording?.action === a.id;
          const warns = savedWarnings(sc, a.id);
          return (
            <div className="sc-row" key={a.id}>
              <div className="sc-info">
                <div className="row-label">{a.label}</div>
                <div className="row-hint">{a.hint}</div>
              </div>
              <div className="sc-keys">
                {list.map((c) =>
                  isRec && recording?.replacing && sameCombo(recording.replacing, c) ? (
                    <RecordingChip key={c.join("+")} onCancel={cancelRecording} />
                  ) : (
                    <div className="sc-combo" key={c.join("+")}>
                      <Keys combo={c} />
                      <button className="iconbtn" aria-label={`Change ${c.join(" + ")}`} onClick={() => startRecording(a.id, c)}>
                        <Icon name="pencil" size={15} />
                      </button>
                      <button
                        className="iconbtn danger"
                        aria-label={`Remove ${c.join(" + ")}`}
                        disabled={a.id === "push_to_talk" && list.length === 1}
                        title={a.id === "push_to_talk" && list.length === 1 ? "Keep at least one push-to-talk shortcut" : undefined}
                        onClick={() => remove(a.id, c)}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </div>
                  ),
                )}
                {list.length === 0 && !isRec && <span className="faint small">Not set</span>}
                {isRec && !recording?.replacing && <RecordingChip onCancel={cancelRecording} />}
                {!isRec && list.length < a.max && (
                  <button className="sc-add" onClick={() => startRecording(a.id)}>
                    <Icon name="plus" size={14} />
                    {list.length === 0 ? "Add shortcut" : "Add another"}
                  </button>
                )}
                {pending?.action === a.id && (
                  <div className={`banner ${pending.check.level}`} role="alert">
                    <Icon name="alert" size={16} />
                    <div>
                      {pending.check.text}
                      <div className="actions">
                        {pending.check.level === "warn" && (
                          <button
                            onClick={() => {
                              put(pending.action, pending.combo, pending.replacing);
                              setPending(null);
                            }}
                          >
                            Use it anyway
                          </button>
                        )}
                        <button onClick={() => startRecording(pending.action, pending.replacing)}>Try another</button>
                        <button onClick={() => setPending(null)}>Cancel</button>
                      </div>
                    </div>
                  </div>
                )}
                {pending?.action !== a.id &&
                  warns.map((w) => (
                    <div className="banner warn" key={w}>
                      <Icon name="alert" size={16} />
                      <div>{w}</div>
                    </div>
                  ))}
              </div>
            </div>
          );
        })}
        <div className="sc-row">
          <div className="sc-info">
            <div className="row-label">Double-tap for hands-free</div>
            <div className="row-hint">Tap push to talk twice quickly, talk as long as you like, then press it again.</div>
          </div>
          <div className="sc-keys">
            <Toggle
              label="Double-tap for hands-free"
              checked={sc.double_tap_hands_free}
              onChange={(v) => apply({ ...sc, double_tap_hands_free: v })}
            />
          </div>
        </div>
      </div>

      <div className="card promo">
        <span className="bubble">
          <Icon name="mouse" size={22} />
        </span>
        <div>
          <div className="row-label">Got a mouse with side buttons?</div>
          <div className="row-hint">Click the pencil and press Mouse 4, Mouse 5 or the wheel. Holding a thumb button to talk feels great.</div>
        </div>
      </div>
    </div>
  );
}

function RecordingChip({ onCancel }: { onCancel: () => void }) {
  return (
    <div className="sc-recording" role="status">
      <span className="pulse" />
      Press your shortcut, then let go…
      <button className="iconbtn" aria-label="Stop recording" onClick={onCancel}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      className={props.checked ? "toggle on" : "toggle"}
      onClick={() => props.onChange(!props.checked)}
    >
      <span />
    </button>
  );
}

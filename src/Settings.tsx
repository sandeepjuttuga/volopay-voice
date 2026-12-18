import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { HOTKEY_LABEL, type DictEntry, type HistoryItem, type Settings } from "./types";

type Tab = "general" | "dictionary" | "history" | "account";
const TABS: { id: Tab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "dictionary", label: "Dictionary" },
  { id: "history", label: "History" },
  { id: "account", label: "API key" },
];

export default function SettingsApp() {
  const [tab, setTab] = useState<Tab>("general");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hasKey, setHasKey] = useState(true);

  const reload = () => {
    invoke<Settings>("get_settings").then(setSettings);
    invoke<boolean>("has_api_key").then((k) => {
      setHasKey(k);
      if (!k) setTab("account");
    });
  };

  useEffect(() => {
    reload();
    const off1 = listen("settings-changed", () => invoke<Settings>("get_settings").then(setSettings));
    const off2 = listen<Tab>("open-tab", (e) => setTab(e.payload));
    return () => {
      off1.then((f) => f());
      off2.then((f) => f());
    };
  }, []);

  const save = async (next: Settings) => {
    setSettings(next);
    await invoke("save_settings", { settings: next });
  };

  if (!settings) return null;

  return (
    <div className="window">
      <nav className="sidebar" aria-label="Settings sections">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            <MicIcon />
          </span>
          Volopay Voice
        </div>
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? "nav active" : "nav"} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === "account" && !hasKey && <span className="badge">Needed</span>}
          </button>
        ))}
        <div className="version">Version 0.1.0</div>
      </nav>
      <main className="content">
        {tab === "general" && <General settings={settings} save={save} />}
        {tab === "dictionary" && <Dictionary settings={settings} save={save} />}
        {tab === "history" && <History />}
        {tab === "account" && <Account hasKey={hasKey} onSaved={reload} />}
      </main>
    </div>
  );
}

function Row(props: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="row">
      <div>
        <div className="row-label">{props.label}</div>
        <div className="row-hint">{props.hint}</div>
      </div>
      <div className="row-control">{props.children}</div>
    </div>
  );
}

function Segmented<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button key={o.value} role="radio" aria-checked={props.value === o.value} className={props.value === o.value ? "on" : ""} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button role="switch" aria-checked={props.checked} aria-label={props.label} className={props.checked ? "toggle on" : "toggle"} onClick={() => props.onChange(!props.checked)}>
      <span />
    </button>
  );
}

function General({ settings: s, save }: { settings: Settings; save: (s: Settings) => void }) {
  return (
    <>
      <header>
        <h1>General</h1>
        <p>How dictation sounds and where it goes.</p>
      </header>
      <Row label="Dictation key" hint={`Hold ${HOTKEY_LABEL[s.hotkey]} to record. Double-tap for hands-free. Esc cancels.`}>
        <select aria-label="Dictation key" value={s.hotkey} onChange={(e) => save({ ...s, hotkey: e.target.value as Settings["hotkey"] })}>
          <option value="RightCtrl">Right Ctrl</option>
          <option value="RightAlt">Right Alt</option>
          <option value="F9">F9</option>
        </select>
      </Row>
      <Row label="You speak" hint="Auto-detect handles Hinglish best">
        <select aria-label="Spoken language" value={s.language ?? ""} onChange={(e) => save({ ...s, language: e.target.value || null })}>
          <option value="">Auto-detect (English + Hinglish)</option>
          <option value="en">English only</option>
          <option value="hi">Hindi</option>
        </select>
      </Row>
      <Row label="Always write in English" hint="Hinglish speech comes out as clean English">
        <Toggle label="Always write in English" checked={s.output_english} onChange={(v) => save({ ...s, output_english: v })} />
      </Row>
      <Row label="Cleanup" hint="Light keeps your words; Polished tidies grammar too">
        <Segmented
          label="Cleanup"
          value={s.cleanup}
          onChange={(v) => save({ ...s, cleanup: v })}
          options={[
            { value: "light", label: "Light" },
            { value: "standard", label: "Standard" },
            { value: "polished", label: "Polished" },
          ]}
        />
      </Row>
      <Row label="Raw mode" hint="Skip cleanup and paste exactly what Whisper heard">
        <Toggle label="Raw mode" checked={s.raw_mode} onChange={(v) => save({ ...s, raw_mode: v })} />
      </Row>
      <Row label="Paste method" hint="Use Type out for apps that block paste">
        <Segmented
          label="Paste method"
          value={s.paste_method}
          onChange={(v) => save({ ...s, paste_method: v })}
          options={[
            { value: "paste", label: "Paste" },
            { value: "type", label: "Type out" },
          ]}
        />
      </Row>
      <Row label="Start when I sign in" hint="Runs quietly in the tray">
        <Toggle label="Start when I sign in" checked={s.start_at_login} onChange={(v) => save({ ...s, start_at_login: v })} />
      </Row>
      <Row label="Keep history" hint="Last 50 dictations, text only, on this PC">
        <Toggle label="Keep history" checked={s.keep_history} onChange={(v) => save({ ...s, keep_history: v })} />
      </Row>
    </>
  );
}

function Dictionary({ settings: s, save }: { settings: Settings; save: (s: Settings) => void }) {
  const [word, setWord] = useState("");
  const [sounds, setSounds] = useState("");

  const add = () => {
    const w = word.trim();
    if (!w) return;
    const entry: DictEntry = { word: w, sounds_like: sounds.split(",").map((x) => x.trim()).filter(Boolean) };
    save({ ...s, dictionary: [entry, ...s.dictionary.filter((d) => d.word.toLowerCase() !== w.toLowerCase())] });
    setWord("");
    setSounds("");
  };

  return (
    <>
      <header>
        <h1>Dictionary</h1>
        <p>Names Volopay Voice should always spell right. Used by both speech-to-text and cleanup.</p>
      </header>
      <form
        className="add-word"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <label>
          Write it as
          <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="Oxso" />
        </label>
        <label>
          When it sounds like (optional, comma separated)
          <input value={sounds} onChange={(e) => setSounds(e.target.value)} placeholder="ox so, oxo" />
        </label>
        <button className="primary" type="submit">
          Add word
        </button>
      </form>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Write it as</th>
              <th>When it sounds like</th>
              <th>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {s.dictionary.map((d) => (
              <tr key={d.word}>
                <td className="strong">{d.word}</td>
                <td className="muted">{d.sounds_like.join(", ") || "—"}</td>
                <td className="right">
                  <button className="link" onClick={() => save({ ...s, dictionary: s.dictionary.filter((x) => x.word !== d.word) })}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function History() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const load = () => invoke<HistoryItem[]>("get_history").then(setItems);
  useEffect(() => {
    load();
    const off = listen("history-changed", load);
    return () => {
      off.then((f) => f());
    };
  }, []);

  return (
    <>
      <header className="header-row">
        <div>
          <h1>History</h1>
          <p>Your last 50 dictations, kept only on this PC.</p>
        </div>
        <button className="link" onClick={() => invoke("clear_history").then(load)}>
          Clear all
        </button>
      </header>
      {items.length === 0 && <p className="muted">Nothing yet. Hold your dictation key and speak.</p>}
      <ul className="history">
        {items.map((h, i) => (
          <li key={i}>
            <p>{h.text}</p>
            <div className="meta">
              <span>
                {new Date(h.at).toLocaleString()} · {(h.ms / 1000).toFixed(1)} s{h.pasted ? "" : " · not pasted"}
              </span>
              <button className="link" onClick={() => navigator.clipboard.writeText(h.text)}>
                Copy
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function Account({ hasKey, onSaved }: { hasKey: boolean; onSaved: () => void }) {
  const [key, setKey] = useState("");
  const [saved, setSaved] = useState(false);
  return (
    <>
      <header>
        <h1>Groq API key</h1>
        <p>Stored in Windows Credential Manager, never in a file. The team version will sign in with Google instead.</p>
      </header>
      <form
        className="key-form"
        onSubmit={async (e) => {
          e.preventDefault();
          await invoke("set_api_key", { key });
          setKey("");
          setSaved(true);
          onSaved();
        }}
      >
        <label>
          API key {hasKey && <span className="ok">· saved</span>}
          <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={hasKey ? "Paste a new key to replace it" : "gsk_..."} />
        </label>
        <button className="primary" type="submit" disabled={!key.trim()}>
          Save key
        </button>
      </form>
      {saved && <p className="ok">Saved. Hold your dictation key in any app to try it.</p>}
    </>
  );
}

function MicIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 14 14">
      <rect x="4.5" y="1" width="5" height="8" rx="2.5" fill="none" stroke="#FFFFFF" strokeWidth="1.4" />
      <path d="M2.5 7a4.5 4.5 0 009 0M7 11.5V13" fill="none" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

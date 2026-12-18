import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { HOTKEY_LABEL, type AppMode, type DictEntry, type HistoryItem, type Settings, type TeamStatus } from "./types";

type Tab = "general" | "dictionary" | "snippets" | "modes" | "history" | "account";
const TABS: { id: Tab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "dictionary", label: "Dictionary" },
  { id: "snippets", label: "Snippets" },
  { id: "modes", label: "App modes" },
  { id: "history", label: "History" },
  { id: "account", label: "Account" },
];

export default function SettingsApp() {
  const [tab, setTab] = useState<Tab>("general");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hasKey, setHasKey] = useState(true);
  const [team, setTeam] = useState<TeamStatus | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);

  const reload = () => {
    // Retry for a few seconds in case the app is still starting up.
    const call = <T,>(cmd: string, ok: (v: T) => void, tries = 10) =>
      invoke<T>(cmd).then(ok, (e) => {
        if (tries > 0) setTimeout(() => call(cmd, ok, tries - 1), 500);
        else setLoadError(`${cmd}: ${String(e)}`);
      });
    call<Settings>("get_settings", setSettings);
    call<TeamStatus>("team_status", setTeam);
    call<boolean>("has_api_key", (k) => {
      setHasKey(k);
      if (!k) setTab("account");
    });
  };

  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    reload();
    const off1 = listen("settings-changed", () => {
      invoke<Settings>("get_settings").then(setSettings);
      invoke<TeamStatus>("team_status").then(setTeam);
    });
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

  if (!settings) {
    return (
      <div style={{ padding: 24, color: "#555" }}>
        <p>Loading…</p>
        {loadError && <pre style={{ whiteSpace: "pre-wrap", color: "#b00" }}>{loadError}</pre>}
        {slow && !loadError && (
          <p>
            This is taking too long. Quit Volopay Voice from the tray icon (bottom-right, near the clock) and open it again. If it still
            shows this, right-click here, choose Inspect, open Console and send a screenshot.
          </p>
        )}
      </div>
    );
  }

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
        <div className="version">Version {__APP_VERSION__}</div>
      </nav>
      <main className="content">
        {tab === "general" && <General settings={settings} save={save} />}
        {tab === "dictionary" && <Dictionary settings={settings} save={save} team={team} />}
        {tab === "snippets" && <Snippets settings={settings} save={save} team={team} />}
        {tab === "modes" && <Modes settings={settings} save={save} team={team} />}
        {tab === "history" && <History />}
        {tab === "account" && <Account hasKey={hasKey} team={team} onSaved={reload} />}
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

function Dictionary({ settings: s, save, team }: { settings: Settings; save: (s: Settings) => void; team: TeamStatus | null }) {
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
            {team?.team.dictionary.map((d) => (
              <tr key={"team-" + d.word}>
                <td className="strong">{d.word}</td>
                <td className="muted">{d.sounds_like.join(", ") || "—"}</td>
                <td className="right muted">Team</td>
              </tr>
            ))}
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

function Snippets({ settings: s, save, team }: { settings: Settings; save: (s: Settings) => void; team: TeamStatus | null }) {
  const [trigger, setTrigger] = useState("");
  const [text, setText] = useState("");
  return (
    <>
      <header>
        <h1>Snippets</h1>
        <p>Say the trigger on its own, and the full text is pasted. “Insert my calendar link” works too.</p>
      </header>
      <form
        className="add-word"
        onSubmit={(e) => {
          e.preventDefault();
          if (!trigger.trim() || !text.trim()) return;
          save({ ...s, snippets: [{ trigger: trigger.trim(), text }, ...s.snippets.filter((x) => x.trigger !== trigger.trim())] });
          setTrigger("");
          setText("");
        }}
      >
        <label>
          When I say
          <input value={trigger} onChange={(e) => setTrigger(e.target.value)} placeholder="my calendar link" />
        </label>
        <label className="grow">
          Paste this
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="https://calendly.com/..." />
        </label>
        <button className="primary" type="submit">
          Add snippet
        </button>
      </form>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When I say</th>
              <th>Paste this</th>
              <th>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {team?.team.snippets.map((x) => (
              <tr key={"team-" + x.trigger}>
                <td className="strong">“{x.trigger}”</td>
                <td className="muted clip">{x.text}</td>
                <td className="right muted">Team</td>
              </tr>
            ))}
            {s.snippets.map((x) => (
              <tr key={x.trigger}>
                <td className="strong">“{x.trigger}”</td>
                <td className="muted clip">{x.text}</td>
                <td className="right">
                  <button className="link" onClick={() => save({ ...s, snippets: s.snippets.filter((y) => y.trigger !== x.trigger) })}>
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

function Modes({ settings: s, save, team }: { settings: Settings; save: (s: Settings) => void; team: TeamStatus | null }) {
  const teamModes = team && team.team.modes.length > 0;
  const modes = teamModes ? team!.team.modes : s.modes;
  const update = (i: number, m: AppMode) => save({ ...s, modes: s.modes.map((x, j) => (j === i ? m : x)) });
  return (
    <>
      <header className="header-row">
        <div>
          <h1>App modes</h1>
          <p>The app you're typing in picks the style.{teamModes ? " Your team manages these." : ""}</p>
        </div>
        <Toggle label="Use app modes" checked={s.modes_enabled} onChange={(v) => save({ ...s, modes_enabled: v })} />
      </header>
      {modes.map((m, i) => (
        <div key={m.name} className="mode-card">
          <div className="mode-head">
            <span className="strong">{m.name}</span>
            <span className="muted">{m.match_apps.join(", ")}</span>
          </div>
          <textarea
            aria-label={`${m.name} style`}
            disabled={!!teamModes}
            defaultValue={m.style}
            onBlur={(e) => e.target.value !== m.style && update(i, { ...m, style: e.target.value })}
          />
        </div>
      ))}
      <div className="note">
        <span className="strong">Voice commands:</span> select text, hold Shift + {HOTKEY_LABEL[s.hotkey]}, and say “make this shorter”, “make it formal”, “translate to English”, or “turn into bullet points”.
      </div>
    </>
  );
}

function Account({ hasKey, team, onSaved }: { hasKey: boolean; team: TeamStatus | null; onSaved: () => void }) {
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    if (team?.joined) invoke("refresh_account");
    // Only on opening the tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openAccount = async () => {
    const url = await invoke<string>("account_url");
    await invoke("open_url", { url });
  };

  if (team?.joined) {
    const acct = team.team.account;
    const usage = team.team.usage;
    const pct = usage && usage.limit_minutes > 0 ? Math.min(100, (usage.minutes / usage.limit_minutes) * 100) : 0;
    return (
      <>
        <header>
          <h1>Account</h1>
          <p>You're signed in. Your dictionary and snippets sync from your account every 15 minutes.</p>
        </header>
        <div className="mode-card">
          <div className="strong">{acct?.name || team.name}</div>
          {acct?.email && <div className="muted">{acct.email}</div>}
          <div className="muted">{acct?.workspace ? `Workspace: ${acct.workspace}` : "Personal account"}</div>
          {usage && (
            <div className="muted">
              This month: {Math.round(usage.minutes)} of {Math.round(usage.limit_minutes)} minutes
              <div style={{ height: 6, background: "#eceef2", borderRadius: 3, marginTop: 6 }}>
                <div style={{ width: `${pct}%`, height: 6, background: pct >= 90 ? "#d33" : "#4f46e5", borderRadius: 3 }} />
              </div>
            </div>
          )}
        </div>
        <div style={{ display: "flex", gap: 16 }}>
          <button className="primary" onClick={openAccount}>
            Manage account in browser
          </button>
          <button className="link" onClick={() => invoke("sign_out").then(onSaved)}>
            Sign out
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <header>
        <h1>Sign in</h1>
        <p>Sign in with Google or your email. Your browser opens; approve this computer there and come back.</p>
      </header>
      <div>
        <button
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setMsg({ ok: true, text: "Waiting for you to approve this computer in your browser…" });
            try {
              const name = await invoke<string>("sign_in");
              setMsg({ ok: true, text: `Welcome, ${name}. Hold your dictation key in any app to try it.` });
              onSaved();
            } catch (err) {
              setMsg({ ok: false, text: String(err) });
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Waiting for browser…" : "Sign in"}
        </button>
      </div>
      <p className="muted small">No account yet? Clicking Sign in lets you create one for free.</p>
      {msg && <p className={msg.ok ? "ok" : "error"}>{msg.text}</p>}
      <div>
        <button className="link" onClick={() => setAdvanced(!advanced)}>
          {advanced ? "Hide advanced" : "Advanced: use your own Groq API key"}
        </button>
      </div>
      {advanced && (
        <form
          className="key-form"
          onSubmit={async (e) => {
            e.preventDefault();
            await invoke("set_api_key", { key });
            setKey("");
            setMsg({ ok: true, text: "Key saved. Hold your dictation key in any app to try it." });
            onSaved();
          }}
        >
          <label>
            Personal Groq API key {hasKey && <span className="ok">· saved</span>}
            <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={hasKey ? "Paste a new key to replace it" : "gsk_..."} />
          </label>
          <button className="primary" type="submit" disabled={!key.trim()}>
            Save key
          </button>
          <p className="muted small">Stored in Windows Credential Manager, never in a file.</p>
        </form>
      )}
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

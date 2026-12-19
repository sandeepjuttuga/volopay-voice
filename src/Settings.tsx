import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Icon, Logo } from "./icons";
import ShortcutsPage, { Keys, Toggle } from "./Shortcuts";
import Notes from "./Notes";
import { comboLabel, type AppMode, type DictEntry, type HistoryItem, type Settings, type Stats, type TeamStatus, type Theme, type UpdateInfo } from "./types";

type Tab = "home" | "shortcuts" | "dictionary" | "snippets" | "style" | "history" | "notes" | "settings" | "account";
const MAIN: { id: Tab; label: string; icon: string }[] = [
  { id: "home", label: "Home", icon: "home" },
  { id: "shortcuts", label: "Shortcuts", icon: "keyboard" },
  { id: "dictionary", label: "Dictionary", icon: "book" },
  { id: "snippets", label: "Snippets", icon: "zap" },
  { id: "style", label: "Style by app", icon: "type" },
  { id: "history", label: "History", icon: "history" },
  { id: "notes", label: "Notes", icon: "mic" },
];

const ACCENTS = [
  { value: "#6a4ce2", name: "Violet" },
  { value: "#2563eb", name: "Blue" },
  { value: "#db2777", name: "Pink" },
  { value: "#0d9488", name: "Teal" },
  { value: "#ea580c", name: "Orange" },
];

function useTheme(theme: Theme | undefined, accent: string | undefined) {
  useLayoutEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || ((theme ?? "system") === "system" && mq.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
  useLayoutEffect(() => {
    if (accent && /^#[0-9a-f]{6}$/i.test(accent)) document.documentElement.style.setProperty("--accent", accent);
  }, [accent]);
}

export default function SettingsApp() {
  const [tab, setTab] = useState<Tab>("home");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hasKey, setHasKey] = useState(true);
  const [team, setTeam] = useState<TeamStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [hideBanner, setHideBanner] = useState(false);
  useTheme(settings?.theme, settings?.accent);

  useEffect(() => {
    const t = setTimeout(() => invoke<UpdateInfo>("check_update").then(setUpdate, () => {}), 2500);
    const off = listen<UpdateInfo>("update-available", (e) => setUpdate(e.payload));
    return () => {
      clearTimeout(t);
      off.then((f) => f());
    };
  }, []);

  const reload = () => {
    // Retry for a few seconds in case the app is still starting up.
    const call = <T,>(cmd: string, ok: (v: T) => void, tries = 10) =>
      invoke<T>(cmd).then(ok, (e) => {
        if (tries > 0) setTimeout(() => call(cmd, ok, tries - 1), 500);
        else setLoadError(`${cmd}: ${String(e)}`);
      });
    call<Settings>("get_settings", setSettings);
    call<TeamStatus>("team_status", setTeam);
    call<boolean>("has_api_key", setHasKey);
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
      invoke<boolean>("has_api_key").then(setHasKey);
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
      <div className="loading">
        <p>Starting Yap…</p>
        {loadError && <pre style={{ whiteSpace: "pre-wrap" }} className="error">{loadError}</pre>}
        {slow && !loadError && (
          <p>
            This is taking too long. Quit Yap from the tray icon (bottom-right, near the clock) and open it again. If it still shows this,
            right-click here, choose Inspect, open Console and send a screenshot.
          </p>
        )}
      </div>
    );
  }

  const name = team?.team.account?.name || team?.name || "";
  const initial = (name.trim()[0] || "Y").toUpperCase();

  return (
    <div className="window">
      <nav className="side" aria-label="Sections">
        <div className="side-brand">
          <Logo size={28} />
          <span>Yap</span>
        </div>
        {MAIN.map((t) => (
          <NavButton key={t.id} {...t} active={tab === t.id} onClick={() => setTab(t.id)} />
        ))}
        <div className="side-bottom">
          <NavButton id="settings" label="Settings" icon="settings" active={tab === "settings"} onClick={() => setTab("settings")} />
          <button className={tab === "account" ? "side-account active" : "side-account"} aria-current={tab === "account" ? "page" : undefined} onClick={() => setTab("account")}>
            <span className="avatar">{hasKey ? initial : <Icon name="user" size={15} />}</span>
            <span className="side-account-text">
              <span className="side-account-name">{hasKey ? name || "Account" : "Sign in"}</span>
              <span className="side-account-sub">{hasKey ? "Account" : "Needed to start"}</span>
            </span>
          </button>
        </div>
      </nav>
      <main className="content">
        {update?.available && !hideBanner && tab !== "settings" && (
          <UpdateBanner info={update} onOpen={() => setTab("settings")} onClose={() => setHideBanner(true)} />
        )}
        {tab === "home" && <Home settings={settings} team={team} hasKey={hasKey} go={setTab} />}
        {tab === "shortcuts" && <ShortcutsPage settings={settings} save={save} />}
        {tab === "dictionary" && <Dictionary settings={settings} save={save} team={team} />}
        {tab === "snippets" && <Snippets settings={settings} save={save} team={team} />}
        {tab === "style" && <Modes settings={settings} save={save} team={team} />}
        {tab === "history" && <History />}
        {tab === "notes" && <Notes />}
        {tab === "settings" && <General settings={settings} save={save} update={update} setUpdate={setUpdate} />}
        {tab === "account" && <Account settings={settings} save={save} hasKey={hasKey} team={team} onSaved={reload} />}
      </main>
    </div>
  );
}

function NavButton(p: { id: string; label: string; icon: string; active: boolean; onClick: () => void }) {
  return (
    <button className={p.active ? "nav active" : "nav"} aria-current={p.active ? "page" : undefined} onClick={p.onClick}>
      <Icon name={p.icon} size={17} />
      {p.label}
    </button>
  );
}

// ---------- Home ----------

const fmt = (n: number) => Math.round(n).toLocaleString();
function fmtMinutes(m: number) {
  if (m < 1) return "0m";
  const h = Math.floor(m / 60);
  return h ? `${h}h ${Math.round(m % 60)}m` : `${Math.round(m)}m`;
}
function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function Home({ settings, team, hasKey, go }: { settings: Settings; team: TeamStatus | null; hasKey: boolean; go: (t: Tab) => void }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ptt = settings.shortcuts.push_to_talk[0] ?? [];
  const first = (team?.team.account?.name || team?.name || "").split(" ")[0];

  useEffect(() => {
    if (!team?.joined) return;
    const load = () => invoke<Stats | null>("get_stats").then(setStats, (e) => setErr(String(e)));
    load();
    const off = listen("history-changed", () => setTimeout(load, 1500));
    return () => {
      off.then((f) => f());
    };
  }, [team?.joined]);

  if (!hasKey) {
    return (
      <div className="page">
        <div className="card hero">
          <Logo size={64} />
          <div>
            <h1>Welcome to Yap</h1>
            <p className="sub">Talk in any app and Yap types it for you, cleaned up and in your style.</p>
            <ol className="steps">
              <li>
                <span className="n">1</span> Sign in with Google or email (free)
              </li>
              <li>
                <span className="n">2</span> Click into any text box
              </li>
              <li>
                <span className="n">3</span> Hold <Keys combo={ptt} /> and talk
              </li>
            </ol>
            <div style={{ marginTop: 18 }}>
              <button className="btn primary" onClick={() => go("account")}>
                Sign in to start
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="head">
        <div>
          <h1>
            {greeting()}
            {first ? `, ${first}` : ""}
          </h1>
          <p className="sub">
            Hold <Keys combo={ptt} /> in any app and start talking.
          </p>
        </div>
        {stats && stats.streak_days > 0 && (
          <div className="streak">
            <Icon name="flame" size={15} />
            {stats.streak_days}-day streak
          </div>
        )}
      </div>

      {!team?.joined && (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            You're using your own Groq key, so stats aren't tracked. Sign in on the Account page to see words dictated, time saved and your streak.
          </p>
        </div>
      )}
      {err && <p className="error">{err}</p>}

      {team?.joined && (
        <>
          <div className="tiles">
            <Tile icon="type" label="Words today" value={stats ? fmt(stats.words_today) : "–"} foot={stats ? `${fmt(stats.words_week)} this week` : ""} />
            <Tile icon="sparkles" label="All time" value={stats ? fmt(stats.words_all) : "–"} foot={stats ? `${fmt(stats.dictations_all)} dictations` : ""} />
            <Tile icon="clock" label="Time saved" value={stats ? fmtMinutes(stats.minutes_saved) : "–"} foot="vs typing at 40 wpm" />
            <Tile
              icon="gauge"
              label="Your speed"
              value={stats?.wpm ? <>{fmt(stats.wpm)} <small>wpm</small></> : "–"}
              foot={stats?.wpm ? "speaking, all time" : "after a few dictations"}
            />
          </div>
          <div className="grid2">
            <div className="card">
              <div className="card-head">
                <h2>Words per day</h2>
                <span className="note">Last 14 days</span>
              </div>
              {stats ? <DayChart days={stats.days} /> : <div className="empty">Loading…</div>}
            </div>
            <div className="card">
              <div className="card-head">
                <h2>Where you yap</h2>
                <span className="note">Last 30 days</span>
              </div>
              {stats && stats.top_apps.length > 0 ? <Apps apps={stats.top_apps} /> : <div className="empty">{stats ? "Dictate in a few apps to see this." : "Loading…"}</div>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Tile(p: { icon: string; label: string; value: React.ReactNode; foot: string }) {
  return (
    <div className="tile">
      <div className="tile-label">
        <Icon name={p.icon} size={16} />
        {p.label}
      </div>
      <div className="tile-value">{p.value}</div>
      <div className="tile-foot">{p.foot}</div>
    </div>
  );
}

function niceMax(v: number) {
  if (v <= 0) return 100;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function DayChart({ days }: { days: Stats["days"] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(480);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 190, L = 36, B = 22, T = 8;
  const max = niceMax(Math.max(...days.map((d) => d.words)));
  const plotW = Math.max(10, w - L);
  const step = plotW / days.length;
  const bw = Math.min(26, step * 0.62);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const label = (d: string) => new Date(d + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return (
    <div className="chart" ref={ref}>
      <svg viewBox={`0 0 ${w} ${H}`} role="img" aria-label="Words dictated per day, last 14 days">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={w} y1={y(max * f)} y2={y(max * f)} stroke="var(--grid)" />
            <text className="axis" x={L - 8} y={y(max * f) + 4} textAnchor="end">
              {max * f >= 1000 ? `${(max * f) / 1000}k` : max * f}
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = L + i * step + (step - bw) / 2;
          const h = Math.max(d.words > 0 ? 3 : 0, y(0) - y(d.words));
          return (
            <g key={d.day} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={L + i * step} y={T} width={step} height={H - T - B} fill="transparent" />
              {h > 0 && (
                <path
                  d={`M${x},${y(0)} v${-(h - 4)} q0,-4 4,-4 h${bw - 8} q4,0 4,4 v${h - 4} z`}
                  fill="var(--series)"
                  opacity={hover === null || hover === i ? 1 : 0.55}
                />
              )}
              {(i % 2 === 1 || days.length <= 7) && (
                <text className="axis" x={x + bw / 2} y={H - 4} textAnchor="middle">
                  {i === days.length - 1 ? "Today" : label(d.day)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="tooltip" style={{ left: L + hover * step + step / 2, top: y(days[hover].words) }}>
          <b>{fmt(days[hover].words)}</b> words · {label(days[hover].day)}
        </div>
      )}
    </div>
  );
}

function Apps({ apps }: { apps: Stats["top_apps"] }) {
  const top = apps.slice(0, 5);
  const rest = apps.slice(5).reduce((a, b) => a + b.share, 0);
  const rows = [...top.map((a, i) => ({ ...a, color: `var(--cat-${i + 1})` })), ...(rest > 0 ? [{ app: "Other", words: 0, share: rest, color: "var(--faint)" }] : [])];
  return (
    <>
      <div className="split" role="img" aria-label={rows.map((r) => `${r.app} ${r.share}%`).join(", ")}>
        {rows.map((r) => (
          <span key={r.app} style={{ flex: Math.max(r.share, 1), background: r.color }} title={`${r.app} · ${r.share}%`} />
        ))}
      </div>
      <div className="legend" style={{ gridTemplateColumns: "1fr" }}>
        {rows.map((r) => (
          <div key={r.app}>
            <i style={{ background: r.color }} />
            {r.app}
            <span className="num">{r.share}%</span>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------- Shared bits ----------

function Row(props: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="row">
      <div>
        <div className="row-label">{props.label}</div>
        {props.hint && <div className="row-hint">{props.hint}</div>}
      </div>
      <div className="row-control">{props.children}</div>
    </div>
  );
}

function Segmented<T extends string>(props: { value: T; options: { value: T; label: string; icon?: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button key={o.value} role="radio" aria-checked={props.value === o.value} className={props.value === o.value ? "on" : ""} onClick={() => props.onChange(o.value)}>
          {o.icon && <Icon name={o.icon} size={14} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Head({ title, sub, children }: { title: string; sub: string; children?: React.ReactNode }) {
  return (
    <div className="head">
      <div>
        <h1>{title}</h1>
        <p className="sub">{sub}</p>
      </div>
      {children}
    </div>
  );
}

// ---------- Settings (general) ----------

function UpdateBanner({ info, onOpen, onClose }: { info: UpdateInfo; onOpen: () => void; onClose: () => void }) {
  return (
    <div className="update-banner" role="status">
      <span className="bubble small"><Icon name="sparkles" size={16} /></span>
      <div style={{ flex: 1 }}>
        <div className="row-label">Yap {info.latest} is out</div>
        <div className="row-hint">{info.notes[0] ?? "A newer version is ready to install."}</div>
      </div>
      <button className="btn primary small" onClick={onOpen}>See what's new</button>
      <button className="iconbtn" aria-label="Hide" onClick={onClose}><Icon name="x" size={15} /></button>
    </div>
  );
}

function About({ update, setUpdate }: { update: UpdateInfo | null; setUpdate: (u: UpdateInfo) => void }) {
  const [busy, setBusy] = useState<"" | "check" | "install">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const check = () => {
    setBusy("check");
    setMsg(null);
    invoke<UpdateInfo>("check_update")
      .then((u) => {
        setUpdate(u);
        if (!u.available) setMsg({ ok: true, text: "You have the newest Yap." });
      }, (e) => setMsg({ ok: false, text: String(e) }))
      .finally(() => setBusy(""));
  };
  useEffect(() => {
    const off = listen("check-update", check);
    return () => {
      off.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const install = () => {
    setBusy("install");
    setMsg({ ok: true, text: "Downloading the update. The installer opens in a few seconds and Yap restarts." });
    invoke("install_update").catch((e) => {
      setMsg({ ok: false, text: String(e) });
      setBusy("");
    });
  };
  return (
    <div className="card">
      <div className="profile">
        <Logo size={44} />
        <div style={{ flex: 1 }}>
          <div className="row-label" style={{ fontSize: 15 }}>Yap {__APP_VERSION__}</div>
          <div className="row-hint">
            {update?.available ? <>Version {update.latest} is ready to install.</> : "Yap checks for updates when it starts and every few hours."}
          </div>
        </div>
        {update?.available ? (
          <button className="btn primary" disabled={busy !== ""} onClick={install}>
            {busy === "install" ? "Updating…" : `Update to ${update.latest}`}
          </button>
        ) : (
          <button className="btn" disabled={busy !== ""} onClick={check}>
            <Icon name="rotate" size={15} />
            {busy === "check" ? "Checking…" : "Check for updates"}
          </button>
        )}
      </div>
      {msg && <p className={msg.ok ? "ok" : "error"} style={{ margin: "12px 0 0" }}>{msg.text}</p>}
      {(update?.available ? update.notes : update?.current_notes ?? []).length > 0 && (
        <div className="whats-new">
          <div className="row-label">{update?.available ? `What's new in ${update.latest}` : `What's new in ${__APP_VERSION__}`}</div>
          <ul>
            {(update?.available ? update.notes : update!.current_notes).map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function General({ settings: s, save, update, setUpdate }: { settings: Settings; save: (s: Settings) => void; update: UpdateInfo | null; setUpdate: (u: UpdateInfo) => void }) {
  return (
    <div className="page">
      <Head title="Settings" sub="How Yap looks, hears you and types." />
      <About update={update} setUpdate={setUpdate} />
      <h2>Appearance</h2>
      <Appearance settings={s} save={save} />
      <h2 style={{ marginTop: 6 }}>Dictation</h2>
      <div className="card rows">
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
        <Row label="Raw mode" hint="Skip cleanup and type exactly what was heard">
          <Toggle label="Raw mode" checked={s.raw_mode} onChange={(v) => save({ ...s, raw_mode: v })} />
        </Row>
        <Row label="How text goes in" hint="Use Type out for apps that block paste">
          <Segmented
            label="How text goes in"
            value={s.paste_method}
            onChange={(v) => save({ ...s, paste_method: v })}
            options={[
              { value: "paste", label: "Paste" },
              { value: "type", label: "Type out" },
            ]}
          />
        </Row>
      </div>
      <h2 style={{ marginTop: 6 }}>System</h2>
      <div className="card rows">
        <Row label="Start Yap when I sign in to Windows" hint="Runs quietly in the tray">
          <Toggle label="Start when I sign in" checked={s.start_at_login} onChange={(v) => save({ ...s, start_at_login: v })} />
        </Row>
        <Row label="Keep history" hint="Your dictations, text only, on this PC">
          <Toggle label="Keep history" checked={s.keep_history} onChange={(v) => save({ ...s, keep_history: v })} />
        </Row>
      </div>
    </div>
  );
}

// ---------- Dictionary ----------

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
  const shared = team?.team.dictionary ?? [];
  return (
    <div className="page">
      <Head title="Dictionary" sub="Names and words Yap should always spell right." />
      <form className="card form" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <label>
          Write it as
          <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="Oxso" />
        </label>
        <label className="grow">
          When it sounds like (optional, comma separated)
          <input value={sounds} onChange={(e) => setSounds(e.target.value)} placeholder="ox so, oxo" />
        </label>
        <button className="btn primary" type="submit" disabled={!word.trim()}>
          <Icon name="plus" size={15} />
          Add word
        </button>
      </form>
      <div className="card flush">
        <table>
          <thead>
            <tr>
              <th>Write it as</th>
              <th>When it sounds like</th>
              <th><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {shared.map((d) => (
              <tr key={"acct-" + d.word}>
                <td className="strong">{d.word}</td>
                <td className="muted">{d.sounds_like.join(", ") || "–"}</td>
                <td className="right"><span className="tag">From website</span></td>
              </tr>
            ))}
            {s.dictionary.map((d) => (
              <tr key={d.word}>
                <td className="strong">{d.word}</td>
                <td className="muted">{d.sounds_like.join(", ") || "–"}</td>
                <td className="right">
                  <button className="iconbtn danger" aria-label={`Remove ${d.word}`} onClick={() => save({ ...s, dictionary: s.dictionary.filter((x) => x.word !== d.word) })}>
                    <Icon name="trash" size={15} />
                  </button>
                </td>
              </tr>
            ))}
            {shared.length + s.dictionary.length === 0 && (
              <tr><td colSpan={3} className="empty">No words yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------- Snippets ----------

function Snippets({ settings: s, save, team }: { settings: Settings; save: (s: Settings) => void; team: TeamStatus | null }) {
  const [trigger, setTrigger] = useState("");
  const [text, setText] = useState("");
  const shared = team?.team.snippets ?? [];
  return (
    <div className="page">
      <Head title="Snippets" sub="Say the trigger on its own and Yap types the full text. “Insert my calendar link” works too." />
      <form
        className="card form"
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
          Type this
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="https://calendly.com/..." />
        </label>
        <button className="btn primary" type="submit" disabled={!trigger.trim() || !text.trim()}>
          <Icon name="plus" size={15} />
          Add snippet
        </button>
      </form>
      <div className="card flush">
        <table>
          <thead>
            <tr>
              <th>When I say</th>
              <th>Type this</th>
              <th><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {shared.map((x) => (
              <tr key={"acct-" + x.trigger}>
                <td className="strong">“{x.trigger}”</td>
                <td className="muted clip">{x.text}</td>
                <td className="right"><span className="tag">From website</span></td>
              </tr>
            ))}
            {s.snippets.map((x) => (
              <tr key={x.trigger}>
                <td className="strong">“{x.trigger}”</td>
                <td className="muted clip">{x.text}</td>
                <td className="right">
                  <button className="iconbtn danger" aria-label={`Remove ${x.trigger}`} onClick={() => save({ ...s, snippets: s.snippets.filter((y) => y.trigger !== x.trigger) })}>
                    <Icon name="trash" size={15} />
                  </button>
                </td>
              </tr>
            ))}
            {shared.length + s.snippets.length === 0 && (
              <tr><td colSpan={3} className="empty">No snippets yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------- Style by app ----------

function Modes({ settings: s, save, team }: { settings: Settings; save: (s: Settings) => void; team: TeamStatus | null }) {
  const managed = !!team && team.team.modes.length > 0;
  const modes = managed ? team!.team.modes : s.modes;
  const update = (i: number, m: AppMode) => save({ ...s, modes: s.modes.map((x, j) => (j === i ? m : x)) });
  const edit = s.shortcuts.edit_by_voice[0];
  return (
    <div className="page">
      <Head title="Style by app" sub="Yap writes differently depending on the app you're in. Edit any style in plain words.">
        <Toggle label="Use styles by app" checked={s.modes_enabled} onChange={(v) => save({ ...s, modes_enabled: v })} />
      </Head>
      {modes.map((m, i) => (
        <div key={m.name} className="card" style={{ opacity: s.modes_enabled ? 1 : 0.55 }}>
          <div className="card-head" style={{ marginBottom: 10 }}>
            <h2>{m.name}</h2>
            <span className="note">{m.match_apps.join(", ")}</span>
          </div>
          <textarea
            aria-label={`${m.name} style`}
            disabled={managed}
            defaultValue={m.style}
            onBlur={(e) => e.target.value !== m.style && update(i, { ...m, style: e.target.value })}
          />
        </div>
      ))}
      <div className="card promo">
        <span className="bubble"><Icon name="sparkles" size={20} /></span>
        <div>
          <div className="row-label">Edit by voice</div>
          <div className="row-hint">
            Select text, hold {edit ? <Keys combo={edit} /> : "your edit shortcut"} and say “make this shorter”, “more formal”, “translate to English” or “turn into bullet points”.
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- History ----------

function History() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [copied, setCopied] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const load = () => invoke<HistoryItem[]>("get_history").then(setItems);
  useEffect(() => {
    load();
    const off = listen("history-changed", load);
    return () => {
      off.then((f) => f());
    };
  }, []);
  const needle = q.trim().toLowerCase();
  const shown = items
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => !needle || h.text.toLowerCase().includes(needle) || (h.app || "").toLowerCase().includes(needle));
  const copy = (h: HistoryItem, i: number) =>
    navigator.clipboard.writeText(h.text).then(() => {
      setCopied(i);
      setTimeout(() => setCopied(null), 1500);
    });
  return (
    <div className="page">
      <Head title="History" sub="Everything you've dictated on this PC (last 500). The text never leaves this computer. Click one to copy it.">
        {items.length > 0 && (
          <button className="btn" onClick={() => invoke("clear_history").then(load)}>
            <Icon name="trash" size={15} />
            Clear all
          </button>
        )}
      </Head>
      {items.length > 0 && (
        <input className="search" type="search" placeholder="Search your dictations" aria-label="Search your dictations" value={q} onChange={(e) => setQ(e.target.value)} />
      )}
      {items.length === 0 && <div className="card empty">Nothing yet. Hold your shortcut in any app and talk.</div>}
      {items.length > 0 && shown.length === 0 && <div className="card empty">No dictations match “{q}”.</div>}
      <ul className="history">
        {shown.map(({ h, i }) => (
          <li key={i}>
            <button className="history-item" onClick={() => copy(h, i)} title="Copy">
              <p>{h.text}</p>
              <div className="meta">
                <span>
                  {new Date(h.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                  {h.app ? ` · ${h.app}` : ""} · {h.text.split(/\s+/).filter(Boolean).length} words{h.pasted ? "" : " · not pasted"}
                </span>
                <span className="copy-hint">
                  <Icon name={copied === i ? "check" : "copy"} size={14} />
                  {copied === i ? "Copied" : "Copy"}
                </span>
              </div>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------- Account ----------

function Appearance({ settings: s, save }: { settings: Settings; save: (s: Settings) => void }) {
  return (
    <div className="card rows">
      <Row label="Theme">
        <Segmented
          label="Theme"
          value={s.theme}
          onChange={(v) => save({ ...s, theme: v })}
          options={[
            { value: "light", label: "Light", icon: "sun" },
            { value: "dark", label: "Dark", icon: "moon" },
            { value: "system", label: "Match Windows", icon: "monitor" },
          ]}
        />
      </Row>
      <Row label="Accent colour">
        <div className="swatches" role="radiogroup" aria-label="Accent colour">
          {ACCENTS.map((a) => (
            <button
              key={a.value}
              role="radio"
              aria-checked={s.accent === a.value}
              aria-label={a.name}
              title={a.name}
              className={s.accent === a.value ? "swatch on" : "swatch"}
              style={{ background: a.value }}
              onClick={() => save({ ...s, accent: a.value })}
            />
          ))}
        </div>
      </Row>
      <Row label="Recording bar position" hint="Where the little bar shows while you talk">
        <Segmented
          label="Recording bar position"
          value={s.pill_position}
          onChange={(v) => save({ ...s, pill_position: v })}
          options={[
            { value: "bottom", label: "Bottom" },
            { value: "top", label: "Top" },
          ]}
        />
      </Row>
    </div>
  );
}

function Account(props: { settings: Settings; save: (s: Settings) => void; hasKey: boolean; team: TeamStatus | null; onSaved: () => void }) {
  const { settings, save, hasKey, team, onSaved } = props;
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    if (team?.joined) invoke("refresh_account");
    // Only on opening the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openAccount = async () => {
    const url = await invoke<string>("account_url");
    await invoke("open_url", { url });
  };

  const signIn = async () => {
    setBusy(true);
    setMsg({ ok: true, text: "Your browser opened. Approve this computer there, then come back." });
    try {
      const name = await invoke<string>("sign_in");
      setMsg({ ok: true, text: `Welcome, ${name}. Hold ${comboLabel(settings.shortcuts.push_to_talk[0] ?? [])} in any app to try it.` });
      onSaved();
    } catch (err) {
      setMsg({ ok: false, text: String(err) });
    } finally {
      setBusy(false);
    }
  };

  const acct = team?.team.account;
  const name = acct?.name || team?.name || "";

  return (
    <div className="page">
      <Head title="Account" sub={team?.joined ? "Your profile and sign-in on this computer." : "Sign in to start yapping. It's free."} />
      {team?.joined ? (
        <div className="card">
          <div className="profile">
            <span className="avatar">{(name.trim()[0] || "Y").toUpperCase()}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row-label" style={{ fontSize: 16 }}>{name}</div>
              {acct?.email && <div className="muted small">{acct.email}</div>}
            </div>
            <button className="btn" onClick={openAccount}>
              <Icon name="external" size={15} />
              Open on the web
            </button>
            <button className="btn" onClick={() => invoke("sign_out").then(onSaved)}>
              <Icon name="logout" size={15} />
              Sign out
            </button>
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="profile">
            <span className="avatar"><Icon name="user" size={22} /></span>
            <div style={{ flex: 1 }}>
              <div className="row-label">Sign in with Google or email</div>
              <div className="row-hint">Your browser opens. Approve this computer there and you're set. New here? You can create an account on the same page.</div>
            </div>
            <button className="btn primary" disabled={busy} onClick={signIn}>
              {busy ? "Waiting for browser…" : "Sign in"}
            </button>
          </div>
          {msg && <p className={msg.ok ? "ok" : "error"} style={{ margin: "14px 0 0" }}>{msg.text}</p>}
        </div>
      )}


      {!team?.joined && (
        <div>
          <button className="link" onClick={() => setAdvanced(!advanced)}>
            {advanced ? "Hide advanced" : "Advanced: use your own Groq API key"}
          </button>
          {advanced && (
            <form
              className="card form"
              style={{ marginTop: 10 }}
              onSubmit={async (e) => {
                e.preventDefault();
                await invoke("set_api_key", { key });
                setKey("");
                setMsg({ ok: true, text: "Key saved." });
                onSaved();
              }}
            >
              <label className="grow">
                Personal Groq API key {hasKey && <span className="ok">· saved</span>}
                <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={hasKey ? "Paste a new key to replace it" : "gsk_..."} />
              </label>
              <button className="btn primary" type="submit" disabled={!key.trim()}>
                Save key
              </button>
              <p className="faint small" style={{ width: "100%", margin: 0 }}>Stored in Windows Credential Manager, never in a file.</p>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

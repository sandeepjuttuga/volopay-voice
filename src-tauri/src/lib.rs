mod audio;
mod groq;
mod history;
mod hotkey;
mod modes;
mod paste;
mod settings;
mod team;
mod update;
#[cfg(windows)]
mod winhook;

use history::HistoryItem;
use hotkey::HotkeyEvent;
use serde::Serialize;
use settings::Settings;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

/// Dictations shorter than this are treated as accidental presses.
const MIN_SECONDS: f32 = 0.4;

pub struct AppState {
    settings: Mutex<Settings>,
    shortcuts: Arc<Mutex<settings::Shortcuts>>,
    keys: Arc<hotkey::Control>,
    history: Mutex<Vec<HistoryItem>>,
    recorder: Mutex<Option<audio::Recorder>>,
    /// What the hotkey started: a dictation or a voice command, and the app in focus then.
    session: Mutex<Option<Session>>,
    team: Mutex<team::TeamConfig>,
    http: reqwest::Client,
    config_dir: PathBuf,
    data_dir: PathBuf,
}

#[derive(Clone, Debug)]
struct Session {
    command: bool,
    focused: modes::FocusedApp,
}

impl AppState {
    /// Personal settings merged with the team's shared dictionary, snippets and modes.
    fn effective_settings(&self) -> Settings {
        let mut s = self.settings.lock().unwrap().clone();
        let t = self.team.lock().unwrap();
        for d in &t.dictionary {
            if !s.dictionary.iter().any(|x| x.word.eq_ignore_ascii_case(&d.word)) {
                s.dictionary.push(d.clone());
            }
        }
        for sn in &t.snippets {
            if !s.snippets.iter().any(|x| x.trigger.eq_ignore_ascii_case(&sn.trigger)) {
                s.snippets.push(sn.clone());
            }
        }
        if !t.modes.is_empty() {
            s.modes = t.modes.clone();
        }
        if let Some(m) = &t.llm_model {
            s.llm_model = m.clone();
        }
        s
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
enum Pill {
    Listening { command: bool, mode: Option<String> },
    Processing,
    Done { words: usize, ms: u64, preview: String },
    Problem { message: String },
    Hidden,
}

fn set_pill(app: &AppHandle, pill: Pill) {
    let _ = app.emit_to("pill", "pill-state", pill.clone());
    let Some(w) = app.get_webview_window("pill") else { return };
    // The window is sized to the card for each state, so no invisible area blocks clicks.
    let height = match &pill {
        Pill::Hidden => {
            let _ = w.hide();
            return;
        }
        Pill::Listening { .. } | Pill::Processing => 96.0,
        Pill::Done { .. } | Pill::Problem { .. } => 136.0,
    };
    let _ = w.set_size(tauri::LogicalSize::new(392.0, height));
    let top = app.state::<AppState>().settings.lock().unwrap().pill_position == settings::PillPosition::Top;
    place_pill(&w, top, 392.0, height);
    let _ = w.show();
}

/// Centre of the primary screen, above the taskbar or just below the top edge.
fn place_pill(w: &tauri::WebviewWindow, top: bool, width: f64, height: f64) {
    if let Ok(Some(monitor)) = w.primary_monitor() {
        let m = monitor.size();
        let scale = monitor.scale_factor();
        let (pw, ph) = ((width * scale) as i32, (height * scale) as i32);
        let x = (m.width as i32 - pw) / 2;
        let y = if top {
            (16.0 * scale) as i32
        } else {
            m.height as i32 - ph - (72.0 * scale) as i32
        };
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
}

fn hide_pill_later(app: AppHandle, after: Duration) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(after).await;
        // Only hide if nothing new started meanwhile.
        if app.state::<AppState>().recorder.lock().unwrap().is_none() {
            set_pill(&app, Pill::Hidden);
        }
    });
}

fn on_hotkey(app: &AppHandle, ev: HotkeyEvent) {
    let state = app.state::<AppState>();
    match ev {
        HotkeyEvent::Start | HotkeyEvent::StartCommand => {
            let mut rec = state.recorder.lock().unwrap();
            if rec.is_some() {
                return;
            }
            let command = ev == HotkeyEvent::StartCommand;
            let focused = modes::focused_app();
            let settings = state.effective_settings();
            let mode = if settings.modes_enabled && !command {
                modes::pick(&settings.modes, &focused).map(|m| m.name.clone())
            } else {
                None
            };
            match audio::Recorder::start() {
                Ok(r) => {
                    spawn_level_feed(app.clone(), r.level.clone());
                    *rec = Some(r);
                    *state.session.lock().unwrap() = Some(Session { command, focused });
                    set_pill(app, Pill::Listening { command, mode });
                }
                Err(e) => {
                    // The keys are still held; forget them so the next press starts cleanly.
                    state.keys.engine.lock().unwrap().reset();
                    set_pill(app, Pill::Listening { command, mode: None });
                    set_pill(app, Pill::Problem { message: format!("Microphone: {e}") });
                    hide_pill_later(app.clone(), Duration::from_secs(6));
                }
            }
        }
        HotkeyEvent::MakeCommand => {
            if state.recorder.lock().unwrap().is_none() {
                return;
            }
            if let Some(sess) = state.session.lock().unwrap().as_mut() {
                sess.command = true;
            }
            set_pill(app, Pill::Listening { command: true, mode: None });
        }
        HotkeyEvent::PasteLast => {
            let last = state.history.lock().unwrap().first().map(|h| h.text.clone());
            if let Some(text) = last {
                let method = state.settings.lock().unwrap().paste_method.clone();
                let keys = state.keys.clone();
                std::thread::spawn(move || {
                    wait_for_keys_up(&keys);
                    let _ = paste::insert_text(&text, &method);
                });
            }
        }
        HotkeyEvent::Seen(keys, action) => {
            let _ = app.emit_to("settings", "keys-seen", serde_json::json!({ "keys": keys, "action": action }));
        }
        HotkeyEvent::ListenerFailed(msg) => {
            let _ = app.emit_to("settings", "listener-failed", msg.clone());
            set_pill(app, Pill::Problem { message: format!("Yap can't read your keyboard ({msg}). Restart Yap") });
        }
        HotkeyEvent::Captured(combo) => {
            let _ = app.emit_to("settings", "shortcut-captured", combo);
        }
        HotkeyEvent::Cancel => {
            if let Some(r) = state.recorder.lock().unwrap().take() {
                let _ = r.stop();
            }
            set_pill(app, Pill::Hidden);
        }
        HotkeyEvent::Finish => {
            let Some(r) = state.recorder.lock().unwrap().take() else { return };
            let recording = r.stop();
            let session = state.session.lock().unwrap().take().unwrap_or(Session {
                command: false,
                focused: modes::FocusedApp::default(),
            });
            if recording.seconds() < MIN_SECONDS {
                set_pill(app, Pill::Hidden);
                return;
            }
            set_pill(app, Pill::Processing);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let started = Instant::now();
                match process(&app, recording, session).await {
                    Ok(Some(text)) => {
                        let ms = started.elapsed().as_millis() as u64;
                        let mut preview: String = text.chars().take(140).collect();
                        if text.chars().count() > 140 {
                            preview.push('…');
                        }
                        set_pill(&app, Pill::Done { words: text.split_whitespace().count(), ms, preview });
                        hide_pill_later(app.clone(), Duration::from_millis(3500));
                    }
                    Ok(None) => set_pill(&app, Pill::Hidden),
                    Err(e) => {
                        set_pill(&app, Pill::Problem { message: e.to_string() });
                        hide_pill_later(app.clone(), Duration::from_secs(6));
                    }
                }
            });
        }
    }
}

/// Pasting sends Ctrl+V; if the person is still holding Alt or Shift from a shortcut,
/// the app would see Ctrl+Alt+V instead. Wait (briefly) for those keys to come up.
fn wait_for_keys_up(keys: &hotkey::Control) {
    let until = Instant::now() + Duration::from_millis(1500);
    std::thread::sleep(Duration::from_millis(60));
    while Instant::now() < until && !keys.engine.lock().unwrap().held().is_empty() {
        std::thread::sleep(Duration::from_millis(30));
    }
}

/// Sends the live mic level to the pill about 12 times a second while recording.
fn spawn_level_feed(app: AppHandle, level: Arc<std::sync::atomic::AtomicU32>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(80));
        if app.state::<AppState>().recorder.lock().unwrap().is_none() {
            break;
        }
        let _ = app.emit_to("pill", "pill-level", level.load(Ordering::Relaxed));
    });
}

async fn process(app: &AppHandle, recording: audio::Recording, session: Session) -> anyhow::Result<Option<String>> {
    let state = app.state::<AppState>();
    let settings = state.effective_settings();
    let Some(auth) = settings::auth(&settings) else {
        show_settings(app);
        anyhow::bail!("Sign in from Settings to start dictating");
    };
    let started = Instant::now();

    // A voice command needs the selected text; grab it before anything else changes focus.
    let selected = if session.command {
        let keys = state.keys.clone();
        let sel = tauri::async_runtime::spawn_blocking(move || {
            wait_for_keys_up(&keys);
            paste::copy_selection()
        })
        .await??;
        if sel.is_none() {
            anyhow::bail!("Select some text first, then hold your edit-by-voice shortcut");
        }
        sel
    } else {
        None
    };

    let wav = audio::to_wav_16k(&recording)?;
    let raw = groq::transcribe(&state.http, &auth, &settings, wav, &modes::app_label(&session.focused)).await?;
    if raw.is_empty() {
        return Ok(None);
    }

    let text = if let Some(selected) = selected {
        groq::command(&state.http, &auth, &settings, &raw, &selected).await?
    } else if let Some(snippet) = settings.match_snippet(&raw) {
        snippet
    } else if settings.raw_mode {
        raw.clone()
    } else {
        let style = if settings.modes_enabled {
            modes::pick(&settings.modes, &session.focused).map(|m| m.style.clone())
        } else {
            None
        };
        // If cleanup fails, paste the raw transcript rather than lose the dictation.
        groq::cleanup(&state.http, &auth, &settings, &raw, style.as_deref())
            .await
            .unwrap_or_else(|_| raw.clone())
    };

    let method = settings.paste_method.clone();
    let to_paste = text.clone();
    let keys = state.keys.clone();
    let pasted = tauri::async_runtime::spawn_blocking(move || {
        wait_for_keys_up(&keys);
        paste::insert_text(&to_paste, &method)
    })
        .await
        .map(|r| r.is_ok())
        .unwrap_or(false);

    if settings.keep_history {
        let item = HistoryItem {
            text: text.clone(),
            raw,
            at: chrono::Local::now(),
            ms: started.elapsed().as_millis() as u64,
            pasted,
            app: modes::app_label(&session.focused),
        };
        let mut h = state.history.lock().unwrap();
        history::push(&state.data_dir, &mut h, item);
    }
    let _ = app.emit("history-changed", ());
    if !pasted {
        anyhow::bail!("Couldn't paste. Text is saved in History");
    }
    Ok(Some(text))
}

/// Pull the team's shared dictionary, snippets and modes now and every 15 minutes.
fn spawn_team_sync(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            sync_team(&app).await;
            tokio::time::sleep(Duration::from_secs(15 * 60)).await;
        }
    });
}

fn prefs_json(s: &Settings) -> serde_json::Value {
    serde_json::json!({
        "shortcuts": s.shortcuts,
        "modes": s.modes,
        "modes_enabled": s.modes_enabled,
        "version": env!("CARGO_PKG_VERSION"),
    })
}

async fn push_prefs(app: &AppHandle) {
    let state = app.state::<AppState>();
    let (server, prefs) = {
        let s = state.settings.lock().unwrap();
        (s.team_server.clone(), prefs_json(&s))
    };
    if let (Some(base), Some(token)) = (server, settings::get_team_token()) {
        team::push_prefs(&state.http, &base, &token, prefs).await;
    }
}

async fn sync_team(app: &AppHandle) {
    push_prefs(app).await;
    let state = app.state::<AppState>();
    let server = state.settings.lock().unwrap().team_server.clone();
    if let (Some(base), Some(token)) = (server, settings::get_team_token()) {
        match team::fetch_config(&state.http, &base, &token).await {
            Ok(cfg) => {
                *state.team.lock().unwrap() = cfg;
                let _ = app.emit("settings-changed", ());
            }
            // The computer was removed from the account on the website: sign out here too.
            Err(team::FetchError::SignedOut) => {
                let _ = forget_sign_in(&state);
                let _ = app.emit("settings-changed", ());
            }
            Err(team::FetchError::Other(_)) => {}
        }
    }
}

fn forget_sign_in(state: &AppState) -> Result<(), String> {
    settings::set_team_token(None).map_err(|e| e.to_string())?;
    let mut s = state.settings.lock().unwrap();
    s.team_server = None;
    s.team_user = None;
    *state.team.lock().unwrap() = team::TeamConfig::default();
    settings::save(&state.config_dir, &s).map_err(|e| e.to_string())
}

fn show_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

// ---------- Commands used by the settings window ----------

// These run off the main thread (async), so a busy UI thread can never leave the window waiting.
#[tauri::command]
async fn get_settings(state: tauri::State<'_, AppState>) -> Result<Settings, String> {
    Ok(state.settings.lock().unwrap().clone())
}

#[tauri::command]
fn save_settings(app: AppHandle, state: tauri::State<AppState>, mut settings: Settings) -> Result<(), String> {
    {
        // The settings window never edits team membership; keep what's stored.
        let current = state.settings.lock().unwrap();
        settings.team_server = current.team_server.clone();
        settings.team_user = current.team_user.clone();
    }
    settings::save(&state.config_dir, &settings).map_err(|e| e.to_string())?;
    *state.shortcuts.lock().unwrap() = settings.shortcuts.clone();
    let autolaunch = app.autolaunch();
    let _ = if settings.start_at_login { autolaunch.enable() } else { autolaunch.disable() };
    *state.settings.lock().unwrap() = settings;
    let _ = app.emit("settings-changed", ());
    let handle = app.clone();
    tauri::async_runtime::spawn(async move { push_prefs(&handle).await });
    Ok(())
}

#[tauri::command]
async fn has_api_key(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    let s = state.settings.lock().unwrap().clone();
    Ok(settings::auth(&s).is_some())
}

#[tauri::command]
fn set_api_key(key: String) -> Result<(), String> {
    settings::set_api_key(&key).map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct TeamStatus {
    joined: bool,
    server: Option<String>,
    name: Option<String>,
    team: team::TeamConfig,
}

#[tauri::command]
async fn team_status(state: tauri::State<'_, AppState>) -> Result<TeamStatus, String> {
    let s = state.settings.lock().unwrap().clone();
    let team = state.team.lock().unwrap().clone();
    Ok(TeamStatus {
        joined: s.team_server.is_some() && settings::get_team_token().is_some(),
        server: s.team_server,
        name: s.team_user,
        team,
    })
}

/// Browser sign-in: open the website, wait for the person to approve this computer,
/// then keep the device token in the OS keychain.
#[tauri::command]
async fn sign_in(app: AppHandle) -> Result<String, String> {
    let state = app.state::<AppState>();
    let base = team::DEFAULT_SERVER.to_string();
    let start = team::connect_start(&state.http, &base).await.map_err(|e| e.to_string())?;
    if open::that_detached(&start.url).is_err() {
        return Err(format!("Couldn't open your browser. Go to {} to finish signing in", start.url));
    }
    let deadline = Instant::now() + Duration::from_secs(10 * 60);
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_secs(2)).await;
        match team::connect_poll(&state.http, &base, &start.code).await {
            Ok(team::Poll::Pending) | Err(_) => continue,
            Ok(team::Poll::Expired) => break,
            Ok(team::Poll::Approved { token, name, email }) => {
                settings::set_team_token(Some(&token)).map_err(|e| e.to_string())?;
                let who = if name.is_empty() { email } else { name };
                {
                    let mut s = state.settings.lock().unwrap();
                    s.team_server = Some(base.clone());
                    s.team_user = Some(who.clone());
                    settings::save(&state.config_dir, &s).map_err(|e| e.to_string())?;
                }
                sync_team(&app).await;
                return Ok(who);
            }
        }
    }
    Err("Sign-in timed out. Click Sign in to try again".into())
}

#[tauri::command]
async fn sign_out(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let server = state.settings.lock().unwrap().team_server.clone();
    if let (Some(base), Some(token)) = (server, settings::get_team_token()) {
        team::sign_out(&state.http, &base, &token).await;
    }
    forget_sign_in(&state)?;
    let _ = app.emit("settings-changed", ());
    Ok(())
}

#[tauri::command]
async fn refresh_account(app: AppHandle) {
    sync_team(&app).await;
}

#[tauri::command]
fn account_url() -> String {
    format!("{}/app", team::DEFAULT_SERVER)
}

/// Personal stats from the website (words dictated, streak, apps). Null when signed out.
#[tauri::command]
async fn get_stats(state: tauri::State<'_, AppState>) -> Result<Option<serde_json::Value>, String> {
    let server = state.settings.lock().unwrap().team_server.clone();
    let (Some(base), Some(token)) = (server, settings::get_team_token()) else { return Ok(None) };
    let tz = -chrono::Local::now().offset().local_minus_utc() / 60;
    team::stats(&state.http, &base, &token, tz).await.map(Some).map_err(|e| e.to_string())
}

#[tauri::command]
async fn check_update(app: AppHandle) -> Result<update::UpdateInfo, String> {
    let state = app.state::<AppState>();
    let (info, _) = update::check(&state.http, team::DEFAULT_SERVER).await.map_err(|e| e.to_string())?;
    Ok(info)
}

/// Downloads the newest installer and runs it; the installer closes Yap and reopens the new one.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let (info, latest) = update::check(&state.http, team::DEFAULT_SERVER).await.map_err(|e| e.to_string())?;
    if !info.available {
        return Err("You already have the newest Yap".into());
    }
    update::download_and_run(&state.http, team::DEFAULT_SERVER, &latest).await.map_err(|e| e.to_string())?;
    tokio::time::sleep(Duration::from_millis(800)).await;
    app.exit(0);
    Ok(())
}

/// Checks a minute after start and then every 6 hours; tells the window and the tray.
fn spawn_update_check(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60)).await;
        loop {
            let http = app.state::<AppState>().http.clone();
            if let Ok((info, _)) = update::check(&http, team::DEFAULT_SERVER).await {
                if info.available {
                    let _ = app.emit("update-available", info.clone());
                    if let Some(tray) = app.tray_by_id("main") {
                        let _ = tray.set_tooltip(Some(format!("Yap · update {} available", info.latest)));
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(6 * 60 * 60)).await;
        }
    });
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with(&format!("{}/", team::DEFAULT_SERVER)) {
        return Err("Not allowed".into());
    }
    open::that_detached(url).map_err(|e| e.to_string())
}

/// Settings is recording a new shortcut: the next keys pressed are sent back
/// as a "shortcut-captured" event instead of starting a dictation.
#[tauri::command]
fn start_shortcut_capture(state: tauri::State<AppState>) {
    state.keys.engine.lock().unwrap().reset();
    state.keys.capturing.store(true, Ordering::SeqCst);
}

/// The × on the recording bar.
#[tauri::command]
fn cancel_dictation(app: AppHandle) {
    app.state::<AppState>().keys.engine.lock().unwrap().reset();
    on_hotkey(&app, HotkeyEvent::Cancel);
}

/// "Open Yap" on the recording card.
#[tauri::command]
fn open_yap(app: AppHandle) {
    show_settings(&app);
}

/// The Shortcuts page's key tester: while on, the app reports which keys it sees.
#[tauri::command]
fn set_key_test(state: tauri::State<AppState>, on: bool) -> Option<String> {
    state.keys.testing.store(on, Ordering::SeqCst);
    state.keys.error.lock().unwrap().clone()
}

#[tauri::command]
fn stop_shortcut_capture(state: tauri::State<AppState>) {
    state.keys.capturing.store(false, Ordering::SeqCst);
}

#[tauri::command]
fn get_history(state: tauri::State<AppState>) -> Vec<HistoryItem> {
    state.history.lock().unwrap().clone()
}

#[tauri::command]
fn clear_history(state: tauri::State<AppState>) {
    let mut h = state.history.lock().unwrap();
    h.clear();
    history::save(&state.data_dir, &h);
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_settings(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            let settings = settings::load(&config_dir);
            let shortcuts = Arc::new(Mutex::new(settings.shortcuts.clone()));
            let keys = Arc::new(hotkey::Control::new());
            let first_run = settings::auth(&settings).is_none();

            app.manage(AppState {
                history: Mutex::new(history::load(&data_dir)),
                settings: Mutex::new(settings),
                shortcuts: shortcuts.clone(),
                keys: keys.clone(),
                recorder: Mutex::new(None),
                session: Mutex::new(None),
                team: Mutex::new(team::TeamConfig::default()),
                http: groq::client(),
                config_dir,
                data_dir,
            });

            // Hotkey listener -> controller thread.
            let (tx, rx) = mpsc::channel::<HotkeyEvent>();
            hotkey::spawn(shortcuts, keys, tx);
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                for ev in rx {
                    on_hotkey(&handle, ev);
                }
            });

            // Create the windows only now, after the app state exists. If a page loads before
            // .manage() runs, its first calls fail and the window stays on "Loading…".
            for cfg in app.config().app.windows.clone() {
                tauri::WebviewWindowBuilder::from_config(app.handle(), &cfg)?.build()?;
            }

            build_tray(app.handle())?;
            spawn_team_sync(app.handle().clone());
            spawn_update_check(app.handle().clone());

            if first_run {
                show_settings(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing Settings hides it; the app keeps running in the tray.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "settings" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            has_api_key,
            set_api_key,
            get_history,
            clear_history,
            team_status,
            sign_in,
            sign_out,
            refresh_account,
            account_url,
            open_url,
            start_shortcut_capture,
            stop_shortcut_capture,
            cancel_dictation,
            set_key_test,
            check_update,
            install_update,
            open_yap,
            get_stats
        ])
        .run(tauri::generate_context!())
        .expect("error while running Yap");
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let raw_on = app.state::<AppState>().settings.lock().unwrap().raw_mode;
    let ptt = app.state::<AppState>().settings.lock().unwrap().shortcuts.push_to_talk.first().map(|c| c.join("+")).unwrap_or_default();
    let status = MenuItem::with_id(app, "status", format!("Yap · hold {ptt}"), false, None::<&str>)?;
    let raw = CheckMenuItem::with_id(app, "raw", "Raw mode (no cleanup)", true, raw_on, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
    let history = MenuItem::with_id(app, "history", "History…", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, "updates", "Check for updates…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&status, &sep, &raw, &sep2, &history, &settings, &updates, &quit])?;

    let raw_item = raw.clone();
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("app icon"))
        .tooltip("Yap")
        .menu(&menu)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "raw" => {
                let state = app.state::<AppState>();
                let mut s = state.settings.lock().unwrap();
                s.raw_mode = !s.raw_mode;
                let _ = raw_item.set_checked(s.raw_mode);
                let _ = settings::save(&state.config_dir, &s);
                let _ = app.emit("settings-changed", ());
            }
            "settings" => show_settings(app),
            "history" => {
                show_settings(app);
                let _ = app.emit_to("settings", "open-tab", "history");
            }
            "updates" => {
                show_settings(app);
                let _ = app.emit_to("settings", "open-tab", "settings");
                let _ = app.emit_to("settings", "check-update", ());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

mod audio;
mod groq;
mod history;
mod hotkey;
mod paste;
mod settings;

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
    hotkey: Arc<Mutex<settings::Hotkey>>,
    history: Mutex<Vec<HistoryItem>>,
    recorder: Mutex<Option<audio::Recorder>>,
    http: reqwest::Client,
    config_dir: PathBuf,
    data_dir: PathBuf,
}

#[derive(Clone, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
enum Pill {
    Listening,
    Processing,
    Done { words: usize, ms: u64 },
    Problem { message: String },
    Hidden,
}

fn set_pill(app: &AppHandle, pill: Pill) {
    let _ = app.emit_to("pill", "pill-state", pill.clone());
    if let Some(w) = app.get_webview_window("pill") {
        match pill {
            Pill::Hidden => {
                let _ = w.hide();
            }
            Pill::Listening => {
                place_pill(&w);
                let _ = w.show();
            }
            _ => {}
        }
    }
}

/// Bottom centre of the primary screen, above the taskbar.
fn place_pill(w: &tauri::WebviewWindow) {
    if let (Ok(Some(monitor)), Ok(size)) = (w.primary_monitor(), w.outer_size()) {
        let m = monitor.size();
        let scale = monitor.scale_factor();
        let x = (m.width as i32 - size.width as i32) / 2;
        let y = m.height as i32 - size.height as i32 - (120.0 * scale) as i32;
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
        HotkeyEvent::Start => {
            let mut rec = state.recorder.lock().unwrap();
            if rec.is_some() {
                return;
            }
            match audio::Recorder::start() {
                Ok(r) => {
                    spawn_level_feed(app.clone(), r.level.clone());
                    *rec = Some(r);
                    set_pill(app, Pill::Listening);
                }
                Err(e) => {
                    set_pill(app, Pill::Listening);
                    set_pill(app, Pill::Problem { message: format!("Microphone: {e}") });
                    hide_pill_later(app.clone(), Duration::from_secs(3));
                }
            }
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
            if recording.seconds() < MIN_SECONDS {
                set_pill(app, Pill::Hidden);
                return;
            }
            set_pill(app, Pill::Processing);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let started = Instant::now();
                match process(&app, recording).await {
                    Ok(Some(text)) => {
                        let ms = started.elapsed().as_millis() as u64;
                        set_pill(&app, Pill::Done { words: text.split_whitespace().count(), ms });
                        hide_pill_later(app.clone(), Duration::from_millis(1200));
                    }
                    Ok(None) => set_pill(&app, Pill::Hidden),
                    Err(e) => {
                        set_pill(&app, Pill::Problem { message: e.to_string() });
                        hide_pill_later(app.clone(), Duration::from_secs(4));
                    }
                }
            });
        }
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

async fn process(app: &AppHandle, recording: audio::Recording) -> anyhow::Result<Option<String>> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let Some(key) = settings::get_api_key() else {
        show_settings(app);
        anyhow::bail!("Add your Groq API key in Settings");
    };
    let started = Instant::now();
    let wav = audio::to_wav_16k(&recording)?;
    let raw = groq::transcribe(&state.http, &key, &settings, wav).await?;
    if raw.is_empty() {
        return Ok(None);
    }
    let text = if settings.raw_mode {
        raw.clone()
    } else {
        // If cleanup fails, paste the raw transcript rather than lose the dictation.
        groq::cleanup(&state.http, &key, &settings, &raw).await.unwrap_or_else(|_| raw.clone())
    };

    let method = settings.paste_method.clone();
    let to_paste = text.clone();
    let pasted = tauri::async_runtime::spawn_blocking(move || paste::insert_text(&to_paste, &method))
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

fn show_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

// ---------- Commands used by the settings window ----------

#[tauri::command]
fn get_settings(state: tauri::State<AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn save_settings(app: AppHandle, state: tauri::State<AppState>, settings: Settings) -> Result<(), String> {
    settings::save(&state.config_dir, &settings).map_err(|e| e.to_string())?;
    *state.hotkey.lock().unwrap() = settings.hotkey.clone();
    let autolaunch = app.autolaunch();
    let _ = if settings.start_at_login { autolaunch.enable() } else { autolaunch.disable() };
    *state.settings.lock().unwrap() = settings;
    let _ = app.emit("settings-changed", ());
    Ok(())
}

#[tauri::command]
fn has_api_key() -> bool {
    settings::get_api_key().is_some()
}

#[tauri::command]
fn set_api_key(key: String) -> Result<(), String> {
    settings::set_api_key(&key).map_err(|e| e.to_string())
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
            let hotkey = Arc::new(Mutex::new(settings.hotkey.clone()));
            let first_run = settings::get_api_key().is_none();

            app.manage(AppState {
                history: Mutex::new(history::load(&data_dir)),
                settings: Mutex::new(settings),
                hotkey: hotkey.clone(),
                recorder: Mutex::new(None),
                http: groq::client(),
                config_dir,
                data_dir,
            });

            // Hotkey listener -> controller thread.
            let (tx, rx) = mpsc::channel::<HotkeyEvent>();
            hotkey::spawn(hotkey, tx);
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                for ev in rx {
                    on_hotkey(&handle, ev);
                }
            });

            build_tray(app.handle())?;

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
            clear_history
        ])
        .run(tauri::generate_context!())
        .expect("error while running Volopay Voice");
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let raw_on = app.state::<AppState>().settings.lock().unwrap().raw_mode;
    let status = MenuItem::with_id(app, "status", "Volopay Voice · hold Right Ctrl", false, None::<&str>)?;
    let raw = CheckMenuItem::with_id(app, "raw", "Raw mode (no cleanup)", true, raw_on, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
    let history = MenuItem::with_id(app, "history", "History…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&status, &sep, &raw, &sep2, &history, &settings, &quit])?;

    let raw_item = raw.clone();
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("app icon"))
        .tooltip("Volopay Voice")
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
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

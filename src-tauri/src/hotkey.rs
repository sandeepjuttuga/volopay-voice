//! Global push-to-talk on a single modifier key (Right Ctrl by default).
//! Registered shortcuts can't use a bare modifier, so we listen to raw key events with rdev.
//!
//! - Hold the key: record while held, finish on release.
//! - Double-tap the key: hands-free; tap once more to finish.
//! - Esc while recording: cancel.
//! - Shift + key: voice command on the selected text.

use crate::settings::Hotkey;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotkeyEvent {
    Start,
    /// Started with Shift held: a voice command on the selected text.
    StartCommand,
    Finish,
    Cancel,
}

const TAP_MAX: Duration = Duration::from_millis(250);
const DOUBLE_TAP_WINDOW: Duration = Duration::from_millis(450);

#[derive(Default)]
struct State {
    key_down: bool,
    pressed_at: Option<Instant>,
    last_tap: Option<Instant>,
    recording: bool,
    hands_free: bool,
    shift_down: bool,
}

fn rdev_key(h: &Hotkey) -> rdev::Key {
    match h {
        Hotkey::RightCtrl => rdev::Key::ControlRight,
        Hotkey::RightAlt => rdev::Key::AltGr,
        Hotkey::F9 => rdev::Key::F9,
    }
}

/// Spawns the listener thread. `current` is read on every event so a hotkey change in
/// Settings takes effect without a restart.
pub fn spawn(current: Arc<Mutex<Hotkey>>, tx: Sender<HotkeyEvent>) {
    std::thread::spawn(move || {
        let state = Arc::new(Mutex::new(State::default()));
        let result = rdev::listen(move |event| {
            let target = rdev_key(&current.lock().unwrap());
            let mut s = state.lock().unwrap();
            match event.event_type {
                rdev::EventType::KeyPress(rdev::Key::ShiftLeft | rdev::Key::ShiftRight) => s.shift_down = true,
                rdev::EventType::KeyRelease(rdev::Key::ShiftLeft | rdev::Key::ShiftRight) => s.shift_down = false,
                rdev::EventType::KeyPress(k) if k == target => {
                    if s.key_down {
                        return; // auto-repeat while held
                    }
                    s.key_down = true;
                    s.pressed_at = Some(Instant::now());
                    if s.hands_free {
                        s.hands_free = false;
                        s.recording = false;
                        let _ = tx.send(HotkeyEvent::Finish);
                    } else if !s.recording {
                        s.recording = true;
                        let ev = if s.shift_down { HotkeyEvent::StartCommand } else { HotkeyEvent::Start };
                        let _ = tx.send(ev);
                    }
                }
                rdev::EventType::KeyRelease(k) if k == target => {
                    s.key_down = false;
                    if !s.recording {
                        return;
                    }
                    let held = s.pressed_at.map(|t| t.elapsed()).unwrap_or_default();
                    if held < TAP_MAX {
                        let now = Instant::now();
                        let double = s.last_tap.map(|t| now - t < DOUBLE_TAP_WINDOW).unwrap_or(false);
                        if double {
                            s.hands_free = true; // keep recording until the next tap
                            s.last_tap = None;
                        } else {
                            s.last_tap = Some(now);
                            s.recording = false;
                            let _ = tx.send(HotkeyEvent::Cancel); // a lone short tap is not a dictation
                        }
                    } else {
                        s.recording = false;
                        let _ = tx.send(HotkeyEvent::Finish);
                    }
                }
                rdev::EventType::KeyPress(rdev::Key::Escape) if s.recording => {
                    s.recording = false;
                    s.hands_free = false;
                    let _ = tx.send(HotkeyEvent::Cancel);
                }
                _ => {}
            }
        });
        if let Err(e) = result {
            eprintln!("hotkey listener stopped: {e:?}");
        }
    });
}

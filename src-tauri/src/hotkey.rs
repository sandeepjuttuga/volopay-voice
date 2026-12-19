//! Global shortcuts, any combination: Ctrl + Win, Right Ctrl, Alt + Shift + V, F8, mouse side buttons.
//! The OS shortcut APIs can't register a bare modifier or a mouse button, so we watch raw input
//! events with rdev and match them against the shortcuts in Settings.
//!
//! - Push to talk: record while held, type on release. Double-tap it for hands-free.
//! - Hands-free: press to start, press again (or push to talk) to stop.
//!   Pressing it while holding push to talk switches to hands-free (Ctrl+Win, then Space).
//! - Edit by voice: like push to talk, but the words change the selected text.
//! - Paste last: types the last dictation again.
//! - Cancel: throws the recording away.

use crate::settings::{Combo, Shortcuts};
use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HotkeyEvent {
    Start,
    /// A voice edit of the selected text.
    StartCommand,
    /// Push to talk turned into a voice edit right after starting (Shift added).
    MakeCommand,
    Finish,
    Cancel,
    PasteLast,
    /// Toggle note-taking session on/off.
    NoteToggle,
    /// The keys pressed while Settings was recording a new shortcut (None: cancelled with Esc).
    Captured(Option<Combo>),
    /// For the key tester: the keys held now, and what Yap did, if anything.
    Seen(Vec<String>, Option<String>),
    /// Toggle note-taking on / off.
    NoteToggle,
    /// The keyboard listener couldn't start.
    ListenerFailed(String),
}

const TAP_MAX: Duration = Duration::from_millis(250);
const DOUBLE_TAP_WINDOW: Duration = Duration::from_millis(450);
/// Another key this soon after push to talk starts means you were typing a normal shortcut.
const STRAY_KEY_WINDOW: Duration = Duration::from_millis(300);
const UPGRADE_WINDOW: Duration = Duration::from_millis(600);
/// Held keys repeat; one not heard from for this long was released without us seeing it.
const STALE_AFTER: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Action {
    PushToTalk,
    HandsFree,
    EditByVoice,
    PasteLast,
    Cancel,
    NoteTaking,
}

#[derive(Debug, Clone)]
enum Mode {
    Idle,
    Holding { combo: Combo, command: bool, at: Instant },
    HandsFree,
}

/// The shortcut state machine, separate from rdev so it can be tested.
pub struct Engine {
    pressed: HashMap<String, Vec<&'static str>>,
    /// When each held key was last seen, to drop keys whose release we never got.
    seen: HashMap<String, Instant>,
    mode: Mode,
    last_tap: Option<(Instant, Combo)>,
}

const MODIFIER_NAMES: &[&str] = &["Ctrl", "Alt", "Shift", "Win", "LeftCtrl", "RightCtrl", "LeftAlt", "RightAlt"];

fn satisfied(combo: &Combo, active: &BTreeSet<&str>) -> bool {
    !combo.is_empty() && combo.iter().all(|k| active.contains(k.as_str()))
}

impl Engine {
    pub fn new() -> Self {
        Self { pressed: HashMap::new(), seen: HashMap::new(), mode: Mode::Idle, last_tap: None }
    }

    fn active(&self) -> BTreeSet<&'static str> {
        self.pressed.values().flatten().copied().collect()
    }

    fn bindings(sc: &Shortcuts) -> Vec<(Action, &Combo)> {
        let mut v = Vec::new();
        for (action, list) in [
            (Action::PushToTalk, &sc.push_to_talk),
            (Action::HandsFree, &sc.hands_free),
            (Action::EditByVoice, &sc.edit_by_voice),
            (Action::PasteLast, &sc.paste_last),
            (Action::Cancel, &sc.cancel),
            (Action::NoteTaking, &sc.note_taking),
            (Action::NoteTaking, &sc.note_taking),
        ] {
            for c in list {
                v.push((action, c));
            }
        }
        v
    }

    /// A key or button went down. `id` is the physical key, `names` what it counts as.
    pub fn down(&mut self, id: &str, names: Vec<&'static str>, sc: &Shortcuts, now: Instant) -> Vec<HotkeyEvent> {
        if names.is_empty() {
            return vec![]; // a key we don't use (or one we sent ourselves)
        }
        // Windows sometimes never reports a release (Win+L, a UAC prompt, a game grabbing
        // the keyboard). A held key repeats every ~30 ms, so one silent for a while is stale.
        let stale: Vec<String> = self
            .seen
            .iter()
            .filter(|(k, t)| {
                matches!(self.mode, Mode::Idle)
                    && k.as_str() != id
                    && !k.starts_with("btn-")
                    && now.saturating_duration_since(**t) > STALE_AFTER
            })
            .map(|(k, _)| k.clone())
            .collect();
        for k in stale {
            self.pressed.remove(&k);
            self.seen.remove(&k);
        }
        let repeat = self.pressed.contains_key(id);
        self.seen.insert(id.to_string(), now);
        if repeat {
            return vec![]; // auto-repeat
        }
        let before = self.active();
        self.pressed.insert(id.to_string(), names.clone());
        let after = self.active();

        // The most specific shortcut that just became complete wins (Ctrl+Win+Space over Ctrl+Win).
        let chosen = Self::bindings(sc)
            .into_iter()
            .filter(|(_, c)| satisfied(c, &after) && !satisfied(c, &before))
            .max_by_key(|(_, c)| c.len())
            .map(|(a, c)| (a, c.clone()));

        let mut out = vec![];
        match (self.mode.clone(), chosen) {
            (Mode::Idle, Some((Action::PushToTalk, combo))) => {
                self.mode = Mode::Holding { combo, command: false, at: now };
                out.push(HotkeyEvent::Start);
            }
            (Mode::Idle, Some((Action::EditByVoice, combo))) => {
                self.mode = Mode::Holding { combo, command: true, at: now };
                out.push(HotkeyEvent::StartCommand);
            }
            (Mode::Idle, Some((Action::HandsFree, _))) => {
                self.mode = Mode::HandsFree;
                out.push(HotkeyEvent::Start);
            }
            (Mode::Idle, Some((Action::PasteLast, _))) => out.push(HotkeyEvent::PasteLast),
            (Mode::Idle, Some((Action::NoteTaking, _))) => out.push(HotkeyEvent::NoteToggle),
            (Mode::Idle, _) => {}

            (Mode::Holding { .. }, Some((Action::HandsFree, _))) => self.mode = Mode::HandsFree,
            (Mode::Holding { command: false, at, .. }, Some((Action::EditByVoice, combo))) if now - at < UPGRADE_WINDOW => {
                self.mode = Mode::Holding { combo, command: true, at };
                out.push(HotkeyEvent::MakeCommand);
            }
            (Mode::Holding { .. }, Some((Action::Cancel, _))) => {
                self.mode = Mode::Idle;
                out.push(HotkeyEvent::Cancel);
            }
            (Mode::Holding { combo, at, .. }, None) => {
                let part_of_shortcut = names.iter().any(|n| combo.iter().any(|k| k == n));
                let is_modifier = names.iter().any(|n| MODIFIER_NAMES.contains(n));
                if !part_of_shortcut && !is_modifier && now - at < STRAY_KEY_WINDOW {
                    self.mode = Mode::Idle;
                    out.push(HotkeyEvent::Cancel);
                }
            }
            (Mode::Holding { .. }, Some(_)) => {}

            (Mode::HandsFree, Some((Action::Cancel, _))) => {
                self.mode = Mode::Idle;
                out.push(HotkeyEvent::Cancel);
            }
            (Mode::HandsFree, Some((Action::HandsFree | Action::PushToTalk | Action::EditByVoice, _))) => {
                self.mode = Mode::Idle;
                out.push(HotkeyEvent::Finish);
            }
            (Mode::HandsFree, _) => {}
        }
        out
    }

    pub fn up(&mut self, id: &str, sc: &Shortcuts, now: Instant) -> Vec<HotkeyEvent> {
        self.seen.remove(id);
        if self.pressed.remove(id).is_none() {
            return vec![];
        }
        let active = self.active();
        let Mode::Holding { combo, at, .. } = self.mode.clone() else { return vec![] };
        if satisfied(&combo, &active) {
            return vec![];
        }
        self.mode = Mode::Idle;
        if now - at >= TAP_MAX {
            return vec![HotkeyEvent::Finish];
        }
        // A quick tap: the second of two quick taps means hands-free.
        let double = sc.double_tap_hands_free
            && self.last_tap.as_ref().map(|(t, c)| now - *t < DOUBLE_TAP_WINDOW && *c == combo).unwrap_or(false);
        if double {
            self.last_tap = None;
            self.mode = Mode::HandsFree;
            vec![]
        } else {
            self.last_tap = Some((now, combo));
            vec![HotkeyEvent::Cancel] // a lone short tap is not a dictation
        }
    }

    /// Names of the keys held right now, for the key tester in Settings.
    pub fn held(&self) -> Vec<&'static str> {
        let mut v: Vec<&'static str> = self.pressed.values().filter_map(|n| n.last().copied()).collect();
        v.sort();
        v
    }

    /// A dictation is being held or running hands-free.
    pub fn busy(&self) -> bool {
        !matches!(self.mode, Mode::Idle)
    }

    /// Recording stopped for another reason (an error, or the app cancelled it).
    pub fn reset(&mut self) {
        self.mode = Mode::Idle;
    }
}

#[cfg_attr(windows, allow(dead_code))]
/// What a physical key counts as. Empty means "ignore".
fn key_names(k: &rdev::Key) -> (String, Vec<&'static str>) {
    use rdev::Key::*;
    let id = format!("{k:?}");
    let names: Vec<&'static str> = match k {
        ControlLeft => vec!["Ctrl", "LeftCtrl"],
        ControlRight => vec!["Ctrl", "RightCtrl"],
        Alt => vec!["Alt", "LeftAlt"],
        AltGr => vec!["Alt", "RightAlt"],
        ShiftLeft | ShiftRight => vec!["Shift"],
        MetaLeft | MetaRight => vec!["Win"],
        Space => vec!["Space"],
        Escape => vec!["Esc"],
        Tab => vec!["Tab"],
        Return => vec!["Enter"],
        Backspace => vec!["Backspace"],
        Delete => vec!["Delete"],
        CapsLock => vec!["CapsLock"],
        BackQuote => vec!["`"],
        Insert => vec!["Insert"],
        Home => vec!["Home"],
        End => vec!["End"],
        PageUp => vec!["PageUp"],
        PageDown => vec!["PageDown"],
        UpArrow => vec!["Up"],
        DownArrow => vec!["Down"],
        LeftArrow => vec!["Left"],
        RightArrow => vec!["Right"],
        PrintScreen => vec!["PrintScreen"],
        ScrollLock => vec!["ScrollLock"],
        Pause => vec!["Pause"],
        F1 => vec!["F1"], F2 => vec!["F2"], F3 => vec!["F3"], F4 => vec!["F4"], F5 => vec!["F5"], F6 => vec!["F6"],
        F7 => vec!["F7"], F8 => vec!["F8"], F9 => vec!["F9"], F10 => vec!["F10"], F11 => vec!["F11"], F12 => vec!["F12"],
        Num0 => vec!["0"], Num1 => vec!["1"], Num2 => vec!["2"], Num3 => vec!["3"], Num4 => vec!["4"],
        Num5 => vec!["5"], Num6 => vec!["6"], Num7 => vec!["7"], Num8 => vec!["8"], Num9 => vec!["9"],
        KeyA => vec!["A"], KeyB => vec!["B"], KeyC => vec!["C"], KeyD => vec!["D"], KeyE => vec!["E"], KeyF => vec!["F"],
        KeyG => vec!["G"], KeyH => vec!["H"], KeyI => vec!["I"], KeyJ => vec!["J"], KeyK => vec!["K"], KeyL => vec!["L"],
        KeyM => vec!["M"], KeyN => vec!["N"], KeyO => vec!["O"], KeyP => vec!["P"], KeyQ => vec!["Q"], KeyR => vec!["R"],
        KeyS => vec!["S"], KeyT => vec!["T"], KeyU => vec!["U"], KeyV => vec!["V"], KeyW => vec!["W"], KeyX => vec!["X"],
        KeyY => vec!["Y"], KeyZ => vec!["Z"],
        Comma => vec![","], Dot => vec!["."], Slash => vec!["/"], SemiColon => vec![";"], Quote => vec!["'"],
        LeftBracket => vec!["["], RightBracket => vec!["]"], BackSlash => vec!["\\"], Minus => vec!["-"], Equal => vec!["="],
        _ => vec![], // includes the masking key we send ourselves
    };
    (id, names)
}

#[cfg_attr(windows, allow(dead_code))]
fn button_names(b: &rdev::Button) -> (String, Vec<&'static str>) {
    let names = match b {
        rdev::Button::Middle => vec!["MiddleClick"],
        rdev::Button::Unknown(1) => vec!["Mouse4"],
        rdev::Button::Unknown(2) => vec!["Mouse5"],
        _ => vec![], // left and right clicks are never shortcuts
    };
    (format!("btn-{b:?}"), names)
}

const ORDER: &[&str] = &["Ctrl", "LeftCtrl", "RightCtrl", "Alt", "LeftAlt", "RightAlt", "Shift", "Win"];

/// Turn the keys held while recording a shortcut into a combo. Modifiers count for either side,
/// unless the shortcut is a single modifier on its own (Right Ctrl).
fn capture_combo(keys: &[Vec<&'static str>]) -> Combo {
    if keys.len() == 1 {
        let n = &keys[0];
        return vec![n.last().copied().unwrap_or_default().to_string()];
    }
    let mut out: Vec<String> = keys.iter().filter_map(|n| n.first().map(|s| s.to_string())).collect();
    out.sort_by_key(|k| ORDER.iter().position(|o| o == k).unwrap_or(ORDER.len()));
    out.dedup();
    out
}

/// Windows opens the Start menu when Win goes up with nothing else pressed in between.
/// Sending an unassigned key while Win is down stops that (the same trick AutoHotkey uses).
fn mask_win_key() {
    #[cfg(windows)]
    std::thread::spawn(crate::winhook::tap_unassigned_key);
}

pub struct Control {
    pub capturing: AtomicBool,
    /// The Shortcuts page is open and wants to see which keys Yap notices.
    pub testing: AtomicBool,
    pub engine: Mutex<Engine>,
    /// Set if the keyboard listener couldn't start or stopped.
    pub error: Mutex<Option<String>>,
}

impl Control {
    pub fn new() -> Self {
        Control { capturing: AtomicBool::new(false), testing: AtomicBool::new(false), engine: Mutex::new(Engine::new()), error: Mutex::new(None) }
    }
}

/// Spawns the listener thread. `shortcuts` is read on every event, so changes in Settings
/// apply at once. While `capturing` is set, key presses are recorded as a new shortcut instead.
pub fn spawn(shortcuts: Arc<Mutex<Shortcuts>>, control: Arc<Control>, tx: Sender<HotkeyEvent>) {
    std::thread::spawn(move || {
        let control_err = control.clone();
        let tx_err = tx.clone();
        let capture: Mutex<(HashMap<String, Vec<&'static str>>, Vec<(String, Vec<&'static str>)>)> = Mutex::new((HashMap::new(), Vec::new()));
        let handle = move |down: bool, id: String, names: Vec<&'static str>| {
            let mut cap = capture.lock().unwrap();
            let (capture_held, capture_all) = &mut *cap;
            if control.capturing.load(Ordering::SeqCst) {
                if down {
                    if names == ["Esc"] && capture_all.is_empty() {
                        control.capturing.store(false, Ordering::SeqCst);
                        let _ = tx.send(HotkeyEvent::Captured(None));
                        return;
                    }
                    if names.contains(&"Win") {
                        mask_win_key();
                    }
                    capture_held.insert(id.clone(), names.clone());
                    if !capture_all.iter().any(|(i, _)| *i == id) {
                        capture_all.push((id, names));
                    }
                } else {
                    capture_held.remove(&id);
                    if capture_held.is_empty() && !capture_all.is_empty() {
                        let keys: Vec<Vec<&'static str>> = capture_all.drain(..).map(|(_, n)| n).collect();
                        control.capturing.store(false, Ordering::SeqCst);
                        let _ = tx.send(HotkeyEvent::Captured(Some(capture_combo(&keys))));
                    }
                }
                return;
            }
            capture_held.clear();
            capture_all.clear();

            let sc = shortcuts.lock().unwrap().clone();
            let now = Instant::now();
            let mut engine = control.engine.lock().unwrap();
            let events = if down { engine.down(&id, names.clone(), &sc, now) } else { engine.up(&id, &sc, now) };
            let busy = engine.busy();
            let held = if control.testing.load(Ordering::Relaxed) { Some(engine.held()) } else { None };
            drop(engine);
            if let Some(held) = held {
                let _ = tx.send(HotkeyEvent::Seen(held.iter().map(|s| s.to_string()).collect(), events.first().map(|e| format!("{e:?}"))));
            }
            // Keep the Start menu shut when Win is part of a shortcut that just did something,
            // or is pressed while a dictation is running. The extra key is harmless otherwise.
            if !events.is_empty() || (down && busy && names.contains(&"Win")) {
                mask_win_key();
            }
            for ev in events {
                let _ = tx.send(ev);
            }
        };

        #[cfg(windows)]
        let result = crate::winhook::listen(Box::new(handle));
        #[cfg(not(windows))]
        let result = rdev::listen(move |event| {
            let (down, id, names) = match &event.event_type {
                rdev::EventType::KeyPress(k) => { let (i, n) = key_names(k); (true, i, n) }
                rdev::EventType::KeyRelease(k) => { let (i, n) = key_names(k); (false, i, n) }
                rdev::EventType::ButtonPress(b) => { let (i, n) = button_names(b); (true, i, n) }
                rdev::EventType::ButtonRelease(b) => { let (i, n) = button_names(b); (false, i, n) }
                _ => return,
            };
            if !names.is_empty() {
                handle(down, id, names);
            }
        })
        .map_err(|e| format!("{e:?}"));

        if let Err(msg) = result {
            *control_err.error.lock().unwrap() = Some(msg.clone());
            let _ = tx_err.send(HotkeyEvent::ListenerFailed(msg));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(keys: &[&str]) -> Vec<String> {
        keys.iter().map(|k| k.to_string()).collect()
    }
    /// The Ctrl + Win layout these tests were written for.
    fn sc() -> Shortcuts {
        Shortcuts {
            push_to_talk: vec![c(&["Ctrl", "Win"])],
            hands_free: vec![c(&["Ctrl", "Win", "Space"])],
            edit_by_voice: vec![c(&["Shift", "Ctrl", "Win"])],
            ..Shortcuts::default()
        }
    }

    #[test]
    fn default_ctrl_shift_to_talk() {
        let d = Shortcuts::default();
        let mut e = Engine::new();
        let t = Instant::now();
        assert!(e.down(CTRL.0, CTRL.1.to_vec(), &d, t).is_empty());
        assert_eq!(e.down(SHIFT.0, SHIFT.1.to_vec(), &d, t), vec![HotkeyEvent::Start]);
        assert_eq!(e.up(SHIFT.0, &d, t + Duration::from_secs(2)), vec![HotkeyEvent::Finish]);
        // Ctrl+Shift+T (reopen tab) must not start a dictation that hangs around.
        let t2 = t + Duration::from_secs(5);
        e.up(CTRL.0, &d, t2);
        e.down(CTRL.0, CTRL.1.to_vec(), &d, t2);
        assert_eq!(e.down(SHIFT.0, SHIFT.1.to_vec(), &d, t2), vec![HotkeyEvent::Start]);
        assert_eq!(e.down("KeyT", vec!["T"], &d, t2 + Duration::from_millis(80)), vec![HotkeyEvent::Cancel]);
    }
    const CTRL: (&str, &[&str]) = ("ControlLeft", &["Ctrl", "LeftCtrl"]);
    const WIN: (&str, &[&str]) = ("MetaLeft", &["Win"]);
    const SPACE: (&str, &[&str]) = ("Space", &["Space"]);
    const SHIFT: (&str, &[&str]) = ("ShiftLeft", &["Shift"]);
    const C: (&str, &[&str]) = ("KeyC", &["C"]);

    fn d(e: &mut Engine, k: (&str, &[&'static str]), t: Instant) -> Vec<HotkeyEvent> {
        e.down(k.0, k.1.to_vec(), &sc(), t)
    }
    fn u(e: &mut Engine, k: (&str, &[&'static str]), t: Instant) -> Vec<HotkeyEvent> {
        e.up(k.0, &sc(), t)
    }

    #[test]
    fn a_key_whose_release_was_missed_does_not_block_shortcuts() {
        let mut e = Engine::new();
        let t = Instant::now();
        let sc = sc();
        // Win went down and its release never arrived (e.g. Win+L).
        e.down(WIN.0, WIN.1.to_vec(), &sc, t);
        let later = t + Duration::from_secs(30);
        assert!(e.down(CTRL.0, CTRL.1.to_vec(), &sc, later).is_empty(), "stale Win is forgotten");
        assert_eq!(e.down(WIN.0, WIN.1.to_vec(), &sc, later + Duration::from_millis(20)), vec![HotkeyEvent::Start]);
    }

    #[test]
    fn hold_ctrl_win_to_talk() {
        let mut e = Engine::new();
        let t = Instant::now();
        assert!(d(&mut e, CTRL, t).is_empty());
        assert_eq!(d(&mut e, WIN, t), vec![HotkeyEvent::Start]);
        assert!(d(&mut e, WIN, t + Duration::from_millis(50)).is_empty(), "auto-repeat ignored");
        assert_eq!(u(&mut e, WIN, t + Duration::from_secs(2)), vec![HotkeyEvent::Finish]);
        assert!(u(&mut e, CTRL, t + Duration::from_secs(2)).is_empty());
    }

    #[test]
    fn add_space_for_hands_free_then_press_again_to_stop() {
        let mut e = Engine::new();
        let t = Instant::now();
        d(&mut e, CTRL, t);
        assert_eq!(d(&mut e, WIN, t), vec![HotkeyEvent::Start]);
        assert!(d(&mut e, SPACE, t + Duration::from_millis(100)).is_empty());
        for k in [SPACE, WIN, CTRL] {
            assert!(u(&mut e, k, t + Duration::from_secs(1)).is_empty(), "still recording");
        }
        let later = t + Duration::from_secs(10);
        d(&mut e, CTRL, later);
        assert_eq!(d(&mut e, WIN, later), vec![HotkeyEvent::Finish]);
    }

    #[test]
    fn shift_makes_it_a_voice_edit() {
        let mut e = Engine::new();
        let t = Instant::now();
        d(&mut e, SHIFT, t);
        d(&mut e, CTRL, t);
        assert_eq!(d(&mut e, WIN, t), vec![HotkeyEvent::StartCommand]);
    }

    #[test]
    fn double_tap_goes_hands_free() {
        let mut e = Engine::new();
        let t = Instant::now();
        d(&mut e, CTRL, t);
        d(&mut e, WIN, t);
        assert_eq!(u(&mut e, WIN, t + Duration::from_millis(100)), vec![HotkeyEvent::Cancel]);
        u(&mut e, CTRL, t + Duration::from_millis(100));
        let t2 = t + Duration::from_millis(250);
        d(&mut e, CTRL, t2);
        assert_eq!(d(&mut e, WIN, t2), vec![HotkeyEvent::Start]);
        assert!(u(&mut e, WIN, t2 + Duration::from_millis(100)).is_empty(), "now hands-free");
    }

    #[test]
    fn typing_a_normal_shortcut_cancels() {
        let mut s = sc();
        s.push_to_talk = vec![vec!["RightCtrl".into()]];
        let mut e = Engine::new();
        let t = Instant::now();
        assert_eq!(e.down("ControlRight", vec!["Ctrl", "RightCtrl"], &s, t), vec![HotkeyEvent::Start]);
        assert_eq!(e.down("KeyC", vec!["C"], &s, t + Duration::from_millis(80)), vec![HotkeyEvent::Cancel]);
        let _ = C;
    }

    #[test]
    fn captures_combos() {
        assert_eq!(capture_combo(&[vec!["Win"], vec!["Ctrl", "LeftCtrl"]]), vec!["Ctrl", "Win"]);
        assert_eq!(capture_combo(&[vec!["Ctrl", "RightCtrl"]]), vec!["RightCtrl"]);
        assert_eq!(capture_combo(&[vec!["Mouse4"]]), vec!["Mouse4"]);
    }
}

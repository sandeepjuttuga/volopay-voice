//! User settings and the personal dictionary, stored as JSON in the app config folder.
//! The Groq API key is kept in the OS keychain (Windows Credential Manager / macOS Keychain),
//! never in the settings file.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const KEYRING_SERVICE: &str = "co.volopay.voice";
const KEYRING_USER: &str = "groq-api-key";
const KEYRING_TEAM: &str = "team-device-token";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Cleanup {
    Light,
    Standard,
    Polished,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PasteMethod {
    Paste,
    Type,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum Hotkey {
    RightCtrl,
    RightAlt,
    F9,
}

/// One shortcut: the keys held together, e.g. ["Ctrl", "Win"] or ["Mouse4"].
/// Names: Ctrl, Alt, Shift, Win (either side), RightCtrl, RightAlt, LeftCtrl, LeftAlt,
/// Space, Esc, Tab, Enter, A-Z, 0-9, F1-F24, Mouse4, Mouse5, MiddleClick.
pub type Combo = Vec<String>;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Shortcuts {
    /// Hold to talk, let go to type.
    pub push_to_talk: Vec<Combo>,
    /// Press once to start, again to stop.
    pub hands_free: Vec<Combo>,
    /// Double-tap a push-to-talk shortcut to go hands-free.
    pub double_tap_hands_free: bool,
    /// Hold with text selected and say what to change.
    pub edit_by_voice: Vec<Combo>,
    /// Type the last dictation again.
    pub paste_last: Vec<Combo>,
    /// Throw away the current recording.
    pub cancel: Vec<Combo>,
    /// Start/stop a note-taking session.
    pub note_taking: Vec<Combo>,
}

fn combo(keys: &[&str]) -> Combo {
    keys.iter().map(|k| k.to_string()).collect()
}

impl Shortcuts {
    /// The defaults that shipped in 0.4.0 and 0.4.1 (Ctrl + Win).
    fn old_defaults() -> Self {
        Self {
            push_to_talk: vec![combo(&["Ctrl", "Win"])],
            hands_free: vec![combo(&["Ctrl", "Win", "Space"])],
            edit_by_voice: vec![combo(&["Shift", "Ctrl", "Win"])],
            note_taking: vec![combo(&["Ctrl", "Shift", "N"])],
            ..Self::default()
        }
    }
}

impl Default for Shortcuts {
    fn default() -> Self {
        Self {
            push_to_talk: vec![combo(&["Ctrl", "Shift"])],
            hands_free: vec![combo(&["Ctrl", "Shift", "Space"])],
            double_tap_hands_free: true,
            edit_by_voice: vec![combo(&["Ctrl", "Alt"])],
            paste_last: vec![combo(&["Alt", "Shift", "V"])],
            cancel: vec![combo(&["Esc"])],
            note_taking: vec![],
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    System,
    Light,
    Dark,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PillPosition {
    Bottom,
    Top,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct DictEntry {
    /// How the word must be written, e.g. "Oxso".
    pub word: String,
    /// How it is often misheard, e.g. ["ox so", "oxo"]. Optional.
    #[serde(default)]
    pub sounds_like: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Snippet {
    /// What you say, e.g. "my calendar link".
    pub trigger: String,
    /// What gets pasted.
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Old single dictation key (0.3 and earlier); kept so upgrades keep working.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hotkey: Option<Hotkey>,
    pub shortcuts: Shortcuts,
    pub theme: Theme,
    /// Accent colour as #rrggbb.
    pub accent: String,
    pub pill_position: PillPosition,
    /// Show the small handle when Yap is idle.
    pub pill_idle_visible: bool,
    pub cleanup: Cleanup,
    pub raw_mode: bool,
    pub paste_method: PasteMethod,
    /// Whisper language hint ("en", "hi"), or None to auto-detect (best for Hinglish).
    pub language: Option<String>,
    /// Always write the final text in English, even when speaking Hinglish.
    pub output_english: bool,
    pub keep_history: bool,
    pub start_at_login: bool,
    pub stt_model: String,
    pub llm_model: String,
    pub dictionary: Vec<DictEntry>,
    pub snippets: Vec<Snippet>,
    pub modes_enabled: bool,
    pub modes: Vec<crate::modes::AppMode>,
    /// Team backend address, set when this app joins with an invite link.
    pub team_server: Option<String>,
    /// Display name the backend returned when joining.
    pub team_user: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            hotkey: None,
            shortcuts: Shortcuts::default(),
            theme: Theme::System,
            accent: "#6a4ce2".into(),
            pill_position: PillPosition::Bottom,
            pill_idle_visible: false,
            cleanup: Cleanup::Standard,
            raw_mode: false,
            paste_method: PasteMethod::Paste,
            language: None,
            output_english: true,
            keep_history: true,
            start_at_login: true,
            stt_model: "whisper-large-v3-turbo".into(),
            llm_model: "openai/gpt-oss-20b".into(),
            dictionary: vec![
                DictEntry { word: "Volopay".into(), sounds_like: vec!["volo pay".into(), "wallow pay".into()] },
                DictEntry { word: "Oxso".into(), sounds_like: vec!["ox so".into(), "oxo".into()] },
            ],
            snippets: vec![],
            modes_enabled: true,
            modes: crate::modes::default_modes(),
            team_server: None,
            team_user: None,
        }
    }
}

pub fn settings_path(config_dir: &Path) -> PathBuf {
    config_dir.join("settings.json")
}

pub fn load(config_dir: &Path) -> Settings {
    let Some(text) = std::fs::read_to_string(settings_path(config_dir)).ok() else {
        return Settings::default();
    };
    let mut s: Settings = serde_json::from_str(&text).unwrap_or_default();
    // Anyone still on the old Ctrl + Win defaults moves to the new Ctrl + Shift ones.
    if s.shortcuts == Shortcuts::old_defaults() {
        s.shortcuts = Shortcuts::default();
    }
    // Notetaker hidden for now — clear any saved shortcut so it doesn't fire.
    s.shortcuts.note_taking.clear();
    // Upgrading from 0.3: keep the old key working next to the new default.
    if let Some(old) = s.hotkey.take() {
        let had_shortcuts = serde_json::from_str::<serde_json::Value>(&text).map(|v| v.get("shortcuts").is_some()).unwrap_or(false);
        if !had_shortcuts {
            let key = match old {
                Hotkey::RightCtrl => "RightCtrl",
                Hotkey::RightAlt => "RightAlt",
                Hotkey::F9 => "F9",
            };
            s.shortcuts.push_to_talk.push(combo(&[key]));
            s.shortcuts.edit_by_voice.push(combo(&["Shift", key]));
        }
    }
    s
}

pub fn save(config_dir: &Path, settings: &Settings) -> Result<()> {
    std::fs::create_dir_all(config_dir).context("creating config folder")?;
    let json = serde_json::to_string_pretty(settings)?;
    std::fs::write(settings_path(config_dir), json).context("writing settings.json")?;
    Ok(())
}

pub fn get_api_key() -> Option<String> {
    if let Ok(k) = std::env::var("GROQ_API_KEY") {
        if !k.trim().is_empty() {
            return Some(k.trim().to_string());
        }
    }
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .ok()?
        .get_password()
        .ok()
        .filter(|k| !k.trim().is_empty())
}

pub fn set_api_key(key: &str) -> Result<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)?;
    if key.trim().is_empty() {
        let _ = entry.delete_credential();
    } else {
        entry.set_password(key.trim())?;
    }
    Ok(())
}

pub fn get_team_token() -> Option<String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_TEAM)
        .ok()?
        .get_password()
        .ok()
        .filter(|k| !k.trim().is_empty())
}

pub fn set_team_token(token: Option<&str>) -> Result<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_TEAM)?;
    match token {
        Some(t) => entry.set_password(t)?,
        None => {
            let _ = entry.delete_credential();
        }
    }
    Ok(())
}

/// Team sign-in wins over a personal key when both exist.
pub fn auth(settings: &Settings) -> Option<crate::groq::Auth> {
    if let (Some(base), Some(token)) = (settings.team_server.clone(), get_team_token()) {
        return Some(crate::groq::Auth::Team { base, token });
    }
    get_api_key().map(crate::groq::Auth::Groq)
}

impl Settings {
    /// Words passed to Whisper as a spelling hint (it accepts a short prompt).
    pub fn whisper_prompt(&self) -> String {
        let words: Vec<&str> = self.dictionary.iter().map(|d| d.word.as_str()).collect();
        if words.is_empty() {
            String::new()
        } else {
            // Keep it short: Whisper only reads roughly the last 224 tokens of the prompt.
            let joined = words.join(", ");
            joined.chars().take(600).collect()
        }
    }
}

fn normalize(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

impl Settings {
    /// If the whole dictation is a snippet trigger ("my calendar link"), return its text.
    pub fn match_snippet(&self, spoken: &str) -> Option<String> {
        let said = normalize(spoken);
        if said.is_empty() {
            return None;
        }
        self.snippets
            .iter()
            .find(|s| {
                let t = normalize(&s.trigger);
                !t.is_empty() && (said == t || said == format!("insert {t}") || said == format!("paste {t}"))
            })
            .map(|s| s.text.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snippet_matches_ignoring_case_and_punctuation() {
        let mut s = Settings::default();
        s.snippets.push(Snippet { trigger: "my calendar link".into(), text: "https://cal.example/x".into() });
        assert_eq!(s.match_snippet("My calendar link."), Some("https://cal.example/x".into()));
        assert_eq!(s.match_snippet("Insert my calendar link"), Some("https://cal.example/x".into()));
        assert_eq!(s.match_snippet("send my calendar link to Priya"), None);
    }
}

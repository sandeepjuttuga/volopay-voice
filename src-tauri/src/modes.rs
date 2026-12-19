//! App modes: the app you're typing in picks the writing style.
//! A mode matches on the focused app's process name or window title (case-insensitive).

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct AppMode {
    pub name: String,
    /// Words to look for in the process name or window title, e.g. "slack", "gmail".
    pub match_apps: Vec<String>,
    /// Instruction added to the cleanup prompt.
    pub style: String,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct FocusedApp {
    pub app: String,
    pub title: String,
}

pub fn default_modes() -> Vec<AppMode> {
    let m = |name: &str, apps: &[&str], style: &str| AppMode {
        name: name.into(),
        match_apps: apps.iter().map(|s| s.to_string()).collect(),
        style: style.into(),
    };
    vec![
        m("Email", &["outlook", "gmail", "superhuman", "thunderbird"],
          "This is an email. Use short paragraphs and a professional, warm tone. Keep a greeting or sign-off only if it was spoken."),
        m("Chat", &["slack", "teams", "whatsapp", "telegram", "discord", "google chat"],
          "This is a chat message. Keep it casual and short. No greeting or sign-off unless spoken. Lowercase start is fine only if the speaker sounds casual."),
        m("Docs", &["notion", "google docs", "word", "confluence", "obsidian"],
          "This is a document. Write polished, well-structured paragraphs and use lists where the speaker lists things."),
        m("Code", &["code.exe", "visual studio code", "cursor", "windowsterminal", "powershell", "cmd.exe", "idea64", "pycharm", "warp", "iterm"],
          "This is a code editor or terminal. Keep identifiers, file names and commands exactly as spoken in code form. Minimal punctuation changes. Do not add markdown."),
    ]
}

pub fn focused_app() -> FocusedApp {
    match active_win_pos_rs::get_active_window() {
        Ok(w) => FocusedApp {
            app: w
                .process_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or(w.app_name),
            title: w.title,
        },
        Err(_) => FocusedApp::default(),
    }
}

/// A friendly name for the app you were typing in, for your stats ("Slack", "Gmail", "Code").
/// Web apps are recognised from the window title, so Gmail in Chrome counts as Gmail.
pub fn app_label(focused: &FocusedApp) -> String {
    const SITES: &[(&str, &str)] = &[
        ("gmail", "Gmail"), ("outlook", "Outlook"), ("slack", "Slack"), ("whatsapp", "WhatsApp"),
        ("chatgpt", "ChatGPT"), ("claude", "Claude"), ("notion", "Notion"), ("linkedin", "LinkedIn"),
        ("microsoft teams", "Teams"), ("google docs", "Google Docs"), ("docs.google", "Google Docs"),
        ("jira", "Jira"), ("github", "GitHub"), ("discord", "Discord"), ("telegram", "Telegram"),
    ];
    let title = focused.title.to_lowercase();
    let app = focused.app.to_lowercase();
    for (key, name) in SITES {
        if title.contains(key) || app.contains(key) {
            return name.to_string();
        }
    }
    let stem = focused.app.trim_end_matches(".exe").trim_end_matches(".EXE");
    let mut c = stem.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

pub fn pick<'a>(modes: &'a [AppMode], focused: &FocusedApp) -> Option<&'a AppMode> {
    let app = focused.app.to_lowercase();
    let title = focused.title.to_lowercase();
    modes.iter().find(|m| {
        m.match_apps.iter().any(|k| {
            let k = k.trim().to_lowercase();
            !k.is_empty() && (app.contains(&k) || title.contains(&k))
        })
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn labels_apps() {
        let f = |app: &str, title: &str| super::app_label(&super::FocusedApp { app: app.into(), title: title.into() });
        assert_eq!(f("chrome.exe", "Inbox (3) - me@x.com - Gmail"), "Gmail");
        assert_eq!(f("Code.exe", "main.rs - yap"), "Code");
        assert_eq!(f("", ""), "");
    }

    use super::*;

    #[test]
    fn picks_by_title_for_browser_apps() {
        let modes = default_modes();
        let f = FocusedApp { app: "chrome.exe".into(), title: "Inbox (3) - Gmail".into() };
        assert_eq!(pick(&modes, &f).unwrap().name, "Email");
    }

    #[test]
    fn picks_by_process() {
        let modes = default_modes();
        let f = FocusedApp { app: "slack.exe".into(), title: "general".into() };
        assert_eq!(pick(&modes, &f).unwrap().name, "Chat");
    }

    #[test]
    fn none_when_unknown() {
        let modes = default_modes();
        let f = FocusedApp { app: "calc.exe".into(), title: "Calculator".into() };
        assert!(pick(&modes, &f).is_none());
    }
}

//! Last 500 dictations, text only, kept on this computer.

use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const MAX_ITEMS: usize = 500;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HistoryItem {
    pub text: String,
    pub raw: String,
    pub at: DateTime<Local>,
    pub ms: u64,
    pub pasted: bool,
    /// The app it was typed into, e.g. "Slack" (empty for older entries).
    #[serde(default)]
    pub app: String,
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join("history.json")
}

pub fn load(data_dir: &Path) -> Vec<HistoryItem> {
    std::fs::read_to_string(path(data_dir))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn push(data_dir: &Path, items: &mut Vec<HistoryItem>, item: HistoryItem) {
    items.insert(0, item);
    items.truncate(MAX_ITEMS);
    save(data_dir, items);
}

pub fn save(data_dir: &Path, items: &[HistoryItem]) {
    let _ = std::fs::create_dir_all(data_dir);
    if let Ok(json) = serde_json::to_string(items) {
        let _ = std::fs::write(path(data_dir), json);
    }
}

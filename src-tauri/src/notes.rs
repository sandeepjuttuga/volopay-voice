//! Note-taking sessions: mic recording with periodic transcription and AI summary.

use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const MAX_ITEMS: usize = 100;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NoteItem {
    pub id: String,
    pub started_at: DateTime<Local>,
    pub ended_at: DateTime<Local>,
    pub duration_secs: u64,
    pub transcript: String,
    pub summary: Option<String>,
    pub app: String,
    #[serde(default)]
    pub has_system_audio: bool,
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join("notes.json")
}

pub fn load(data_dir: &Path) -> Vec<NoteItem> {
    std::fs::read_to_string(path(data_dir))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn push(data_dir: &Path, items: &mut Vec<NoteItem>, item: NoteItem) {
    items.insert(0, item);
    items.truncate(MAX_ITEMS);
    save(data_dir, items);
}

pub fn save(data_dir: &Path, items: &[NoteItem]) {
    let _ = std::fs::create_dir_all(data_dir);
    if let Ok(json) = serde_json::to_string(items) {
        let _ = std::fs::write(path(data_dir), json);
    }
}

pub fn delete(data_dir: &Path, items: &mut Vec<NoteItem>, id: &str) {
    items.retain(|n| n.id != id);
    save(data_dir, items);
}

pub fn gen_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let r: u32 = (ts as u32).wrapping_mul(2654435761);
    format!("{ts:x}-{r:08x}")
}

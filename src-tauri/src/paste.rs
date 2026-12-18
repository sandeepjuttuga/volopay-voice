//! Put text at the cursor of whatever app has focus.
//! "Paste": swap the clipboard, send Ctrl/Cmd+V, then restore the old clipboard.
//! "Type": type the characters one by one, for apps that block paste.

use crate::settings::PasteMethod;
use anyhow::{anyhow, Result};
use enigo::{Direction, Enigo, Key, Keyboard, Settings as EnigoSettings};
use std::thread::sleep;
use std::time::Duration;

#[cfg(target_os = "macos")]
const MODIFIER: Key = Key::Meta;
#[cfg(not(target_os = "macos"))]
const MODIFIER: Key = Key::Control;

pub fn insert_text(text: &str, method: &PasteMethod) -> Result<()> {
    let mut enigo = Enigo::new(&EnigoSettings::default()).map_err(|e| anyhow!("keyboard: {e:?}"))?;
    match method {
        PasteMethod::Type => {
            enigo.text(text).map_err(|e| anyhow!("typing failed: {e:?}"))?;
        }
        PasteMethod::Paste => {
            let mut clipboard = arboard::Clipboard::new()?;
            let previous = clipboard.get_text().ok();
            clipboard.set_text(text.to_string())?;
            sleep(Duration::from_millis(40));

            // The dictation hotkey (e.g. Right Ctrl) may still be reported as held by some
            // apps; release it before sending our own shortcut.
            let _ = enigo.key(Key::Control, Direction::Release);
            enigo.key(MODIFIER, Direction::Press).map_err(|e| anyhow!("{e:?}"))?;
            enigo.key(Key::Unicode('v'), Direction::Click).map_err(|e| anyhow!("{e:?}"))?;
            enigo.key(MODIFIER, Direction::Release).map_err(|e| anyhow!("{e:?}"))?;

            // Give the target app time to read the clipboard before restoring it.
            sleep(Duration::from_millis(250));
            if let Some(prev) = previous {
                let _ = clipboard.set_text(prev);
            }
        }
    }
    Ok(())
}

/// Copy the current selection in the focused app and return it, leaving the clipboard as it was.
pub fn copy_selection() -> Result<Option<String>> {
    let mut enigo = Enigo::new(&EnigoSettings::default()).map_err(|e| anyhow!("keyboard: {e:?}"))?;
    let mut clipboard = arboard::Clipboard::new()?;
    let previous = clipboard.get_text().ok();
    let _ = clipboard.clear();

    // Make sure the user's Shift/Ctrl aren't still reported as held.
    let _ = enigo.key(Key::Shift, Direction::Release);
    let _ = enigo.key(Key::Control, Direction::Release);
    sleep(Duration::from_millis(30));
    enigo.key(MODIFIER, Direction::Press).map_err(|e| anyhow!("{e:?}"))?;
    enigo.key(Key::Unicode('c'), Direction::Click).map_err(|e| anyhow!("{e:?}"))?;
    enigo.key(MODIFIER, Direction::Release).map_err(|e| anyhow!("{e:?}"))?;

    let mut selected = None;
    for _ in 0..10 {
        sleep(Duration::from_millis(30));
        if let Ok(t) = clipboard.get_text() {
            if !t.trim().is_empty() {
                selected = Some(t);
                break;
            }
        }
    }
    match previous {
        Some(prev) => {
            let _ = clipboard.set_text(prev);
        }
        None => {
            let _ = clipboard.clear();
        }
    }
    Ok(selected)
}

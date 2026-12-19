//! Update notices: the website publishes /latest.json with the newest version,
//! and "Update now" downloads that installer and runs it.

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Latest {
    pub version: String,
    pub url: String,
    #[serde(default)]
    pub notes: Vec<String>,
    #[serde(default)]
    pub all_notes: BTreeMap<String, Vec<String>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    pub available: bool,
    pub notes: Vec<String>,
    /// What changed in the version you have now.
    pub current_notes: Vec<String>,
}

fn parse(v: &str) -> Vec<u64> {
    v.trim_start_matches('v').split('.').map(|p| p.parse().unwrap_or(0)).collect()
}

pub fn is_newer(latest: &str, current: &str) -> bool {
    parse(latest) > parse(current)
}

pub async fn check(http: &reqwest::Client, base: &str) -> Result<(UpdateInfo, Latest)> {
    let res = http
        .get(format!("{base}/latest.json"))
        .header("cache-control", "no-cache")
        .send()
        .await
        .context("Couldn't check for updates. Check your internet connection")?;
    if !res.status().is_success() {
        return Err(anyhow!("Couldn't check for updates ({})", res.status()));
    }
    let latest: Latest = res.json().await.context("Couldn't read the update info")?;
    let current = env!("CARGO_PKG_VERSION").to_string();
    let info = UpdateInfo {
        available: is_newer(&latest.version, &current),
        current_notes: latest.all_notes.get(&current).cloned().unwrap_or_default(),
        current,
        latest: latest.version.clone(),
        notes: latest.notes.clone(),
    };
    Ok((info, latest))
}

/// Downloads the installer to the temp folder and starts it. The installer closes Yap itself.
pub async fn download_and_run(http: &reqwest::Client, base: &str, latest: &Latest) -> Result<()> {
    let url = if latest.url.starts_with('/') { format!("{base}{}", latest.url) } else { format!("{base}/download/Yap-Setup.exe") };
    let bytes = http.get(&url).send().await.context("Couldn't download the update")?.error_for_status()?.bytes().await?;
    if bytes.len() < 500_000 || &bytes[..2] != b"MZ" {
        return Err(anyhow!("The download didn't look like an installer. Try again later"));
    }
    let safe: String = latest.version.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.').collect();
    let path = std::env::temp_dir().join(format!("Yap-Setup-{safe}.exe"));
    std::fs::write(&path, &bytes).context("Couldn't save the update")?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(&path).spawn().context("Couldn't start the installer")?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err(anyhow!("Updates install automatically on Windows only for now"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions() {
        assert!(is_newer("0.4.1", "0.4.0"));
        assert!(is_newer("0.10.0", "0.9.9"));
        assert!(!is_newer("0.4.0", "0.4.0"));
        assert!(!is_newer("0.3.9", "0.4.0"));
    }
}

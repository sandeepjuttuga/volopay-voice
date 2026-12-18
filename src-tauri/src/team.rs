//! Joining the team backend with an invite link, and syncing the shared dictionary,
//! snippets and app modes from it.

use crate::modes::AppMode;
use crate::settings::{DictEntry, Snippet};
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct TeamConfig {
    pub dictionary: Vec<DictEntry>,
    pub snippets: Vec<Snippet>,
    pub modes: Vec<AppMode>,
    pub llm_model: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Joined {
    pub token: String,
    pub name: String,
}

/// "https://voice-api.example.workers.dev/join/VV-ABCD-EFGH" -> (base, code)
pub fn parse_invite(link: &str) -> Result<(String, String)> {
    let link = link.trim();
    let idx = link
        .find("/join/")
        .ok_or_else(|| anyhow!("That doesn't look like an invite link"))?;
    let base = link[..idx].trim_end_matches('/').to_string();
    let code = link[idx + 6..].trim_matches('/').to_string();
    if !(base.starts_with("https://") || base.starts_with("http://localhost")) || code.is_empty() {
        return Err(anyhow!("That doesn't look like an invite link"));
    }
    Ok((base, code))
}

pub async fn join(http: &reqwest::Client, base: &str, code: &str) -> Result<Joined> {
    let device = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "computer".into());
    let res = http
        .post(format!("{base}/v1/join"))
        .json(&json!({ "code": code, "device": device, "os": std::env::consts::OS, "version": env!("CARGO_PKG_VERSION") }))
        .send()
        .await
        .context("could not reach the team server")?;
    if !res.status().is_success() {
        let body: serde_json::Value = res.json().await.unwrap_or_default();
        return Err(anyhow!(body["error"].as_str().unwrap_or("Invite not valid").to_string()));
    }
    Ok(res.json().await?)
}

pub async fn fetch_config(http: &reqwest::Client, base: &str, token: &str) -> Result<TeamConfig> {
    let res = http
        .get(format!("{base}/v1/config"))
        .bearer_auth(token)
        .header("x-app-version", env!("CARGO_PKG_VERSION"))
        .send()
        .await?;
    if !res.status().is_success() {
        return Err(anyhow!("team config: {}", res.status()));
    }
    Ok(res.json().await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_invite_links() {
        let (b, c) = parse_invite("https://voice.example.workers.dev/join/VV-AB12-CD34").unwrap();
        assert_eq!(b, "https://voice.example.workers.dev");
        assert_eq!(c, "VV-AB12-CD34");
        assert!(parse_invite("hello").is_err());
        assert!(parse_invite("ftp://x/join/abc").is_err());
    }
}

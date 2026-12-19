//! Signing in to a Yap account through the browser, and syncing the
//! dictionary, snippets and app modes the account (and its workspace) has on the server.

use crate::modes::AppMode;
use crate::settings::{DictEntry, Snippet};
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;

/// The hosted server. Builds can point elsewhere with VV_SERVER=https://... at compile time.
pub const DEFAULT_SERVER: &str = match option_env!("VV_SERVER") {
    Some(s) => s,
    None => "https://volopay-voice-api.sandeep-juttuga.workers.dev",
};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AccountInfo {
    pub name: String,
    pub email: String,
    pub workspace: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Usage {
    pub minutes: f64,
    pub limit_minutes: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct TeamConfig {
    pub account: Option<AccountInfo>,
    pub usage: Option<Usage>,
    pub dictionary: Vec<DictEntry>,
    pub snippets: Vec<Snippet>,
    pub modes: Vec<AppMode>,
    pub llm_model: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ConnectStart {
    pub code: String,
    pub url: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Poll {
    Pending,
    Expired,
    Approved {
        token: String,
        #[serde(default)]
        name: String,
        #[serde(default)]
        email: String,
    },
}

fn device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Computer".into())
}

pub async fn connect_start(http: &reqwest::Client, base: &str) -> Result<ConnectStart> {
    let res = http
        .post(format!("{base}/v1/connect/start"))
        .json(&json!({ "device": device_name(), "os": std::env::consts::OS, "version": env!("CARGO_PKG_VERSION") }))
        .send()
        .await
        .context("Couldn't reach Yap. Check your internet connection")?;
    if !res.status().is_success() {
        return Err(anyhow!("Sign-in didn't start ({})", res.status()));
    }
    Ok(res.json().await?)
}

pub async fn connect_poll(http: &reqwest::Client, base: &str, code: &str) -> Result<Poll> {
    let res = http.post(format!("{base}/v1/connect/poll")).json(&json!({ "code": code })).send().await?;
    Ok(res.json().await?)
}

pub async fn sign_out(http: &reqwest::Client, base: &str, token: &str) {
    let _ = http.post(format!("{base}/v1/signout")).bearer_auth(token).send().await;
}

pub enum FetchError {
    SignedOut,
    Other(#[allow(dead_code)] anyhow::Error),
}

pub async fn fetch_config(http: &reqwest::Client, base: &str, token: &str) -> std::result::Result<TeamConfig, FetchError> {
    let res = http
        .get(format!("{base}/v1/config"))
        .bearer_auth(token)
        .header("x-app-version", env!("CARGO_PKG_VERSION"))
        .send()
        .await
        .map_err(|e| FetchError::Other(e.into()))?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(FetchError::SignedOut);
    }
    if !res.status().is_success() {
        return Err(FetchError::Other(anyhow!("config: {}", res.status())));
    }
    res.json().await.map_err(|e| FetchError::Other(e.into()))
}

/// Tell the website which shortcuts and styles this app uses, so it can show them.
pub async fn push_prefs(http: &reqwest::Client, base: &str, token: &str, prefs: serde_json::Value) {
    let _ = http
        .post(format!("{base}/v1/prefs"))
        .bearer_auth(token)
        .header("x-app-version", env!("CARGO_PKG_VERSION"))
        .json(&prefs)
        .send()
        .await;
}

pub async fn stats(http: &reqwest::Client, base: &str, token: &str, tz: i32) -> Result<serde_json::Value> {
    let res = http.get(format!("{base}/v1/stats?tz={tz}")).bearer_auth(token).send().await
        .context("Couldn't load your stats. Check your internet connection")?;
    if !res.status().is_success() {
        return Err(anyhow!("Couldn't load your stats ({})", res.status()));
    }
    Ok(res.json().await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_poll_responses() {
        let p: Poll = serde_json::from_str(r#"{"status":"pending"}"#).unwrap();
        assert!(matches!(p, Poll::Pending));
        let p: Poll = serde_json::from_str(r#"{"status":"approved","token":"abc","name":"Bob","email":"b@x.co"}"#).unwrap();
        assert!(matches!(p, Poll::Approved { ref token, .. } if token == "abc"));
        let c: TeamConfig = serde_json::from_str(
            r#"{"account":{"name":"Bob","email":"b@x.co","workspace":null},"dictionary":[],"snippets":[],"modes":[],"llm_model":null,"usage":{"minutes":1.5,"limit_minutes":120}}"#,
        )
        .unwrap();
        assert_eq!(c.usage.unwrap().limit_minutes, 120.0);
    }
}

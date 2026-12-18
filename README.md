# Volopay Voice

Hold a key, speak, release, and clean text appears at your cursor in any app. An internal replacement for Wispr Flow.

**Status:** Phase 1 (personal MVP, Windows first). Plan: see the build plan doc in the project.

## How it works

1. Hold **Right Ctrl** (configurable). A small pill shows you're being recorded. Esc cancels.
2. Release. Audio goes to Groq Whisper (`whisper-large-v3-turbo`) with your dictionary as a spelling hint.
3. A fast LLM (`openai/gpt-oss-20b` on Groq) removes fillers, fixes punctuation, applies self-corrections and writes Hinglish as English.
4. The text is pasted at your cursor (clipboard swap + Ctrl+V, then your old clipboard is restored). "Type out" mode is there for apps that block paste.

Double-tap the key for hands-free dictation; tap again to finish.

## Install without building (Windows)

Every push to `main` builds Windows installers in GitHub Actions.

1. Open the repo's **Actions** tab, pick the latest green **Build** run.
2. Download **volopay-voice-windows**, unzip, run the `.msi` (or the `-setup.exe`).
3. Windows may warn about an unknown publisher until code signing is added in Phase 3. Choose **More info → Run anyway**.
4. Settings opens on first launch. Paste your Groq API key (from console.groq.com → API Keys). It is stored in Windows Credential Manager.

## Develop on Windows

One-time setup:

- [Node.js 20+](https://nodejs.org)
- [Rust](https://rustup.rs) (default stable toolchain)
- [Visual Studio C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with the "Desktop development with C++" workload
- WebView2 is already on Windows 10/11

Then:

```powershell
git clone https://github.com/sandeepjuttuga/volopay-voice
cd volopay-voice
npm install
npm run tauri dev      # run with hot reload
npm run tauri build    # make installers in src-tauri/target/release/bundle
```

Optional: set `GROQ_API_KEY` in your environment instead of using the Settings screen.

## Code map

| Path | What it does |
| --- | --- |
| `src-tauri/src/hotkey.rs` | Push-to-talk on a bare modifier key (hold, double-tap, Esc) |
| `src-tauri/src/audio.rs` | Mic capture, 16 kHz mono WAV encoding |
| `src-tauri/src/groq.rs` | Whisper call and the cleanup prompt |
| `src-tauri/src/paste.rs` | Clipboard-swap paste and type-out fallback |
| `src-tauri/src/settings.rs` | Settings JSON, dictionary, API key in the OS keychain |
| `src-tauri/src/history.rs` | Last 50 dictations, text only |
| `src-tauri/src/lib.rs` | Tray, windows, and the record → transcribe → clean → paste flow |
| `src/Pill.tsx` | Floating mic pill |
| `src/Settings.tsx` | Settings window: General, Dictionary, History, API key |

## Privacy

Audio is held in memory, sent once to Groq, and dropped. History is text only and stays on this PC. No key is stored in files.

## Team server (Phase 3)

`server/` is a Cloudflare Worker with a D1 database. It:

- serves the **admin dashboard** at `/admin` (invite people, remove access, see usage and cost, edit the team dictionary, snippets and app modes),
- hands out **invite links** (`/join/VV-XXXX-XXXX`) that people paste into the app under Settings → Account,
- proxies speech-to-text and cleanup to Groq, so the Groq key never sits on a laptop, and logs usage per person.

### Deploying

The **Deploy team server** workflow deploys on every push to `server/`. It needs four repository secrets (Settings → Secrets and variables → Actions):

| Secret | Where to get it |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" template, plus D1 Edit permission |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → right-hand side |
| `GROQ_API_KEY` | console.groq.com → API Keys |
| `ADMIN_PASSWORD` | Any long password you choose; used to sign in to `/admin` |

The run summary shows the dashboard address.

### Local development

```bash
cd server
npm install
printf 'ADMIN_PASSWORD=dev\nGROQ_API_KEY=gsk_...\n' > .dev.vars
npx wrangler d1 migrations apply volopay-voice --local
npm run dev      # http://localhost:8787/admin
```

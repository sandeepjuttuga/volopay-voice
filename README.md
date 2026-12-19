# Yap

Hold a key, speak, release, and clean text appears at your cursor in any app. A Wispr Flow alternative. (It used to be called Volopay Voice; the repo, binary name and app id keep the old name so upgrades keep settings and sign-in.)

**Status:** 0.4 (Windows). Download from the website, sign in with Google or email, and hold Ctrl + Win.

## How it works

1. Hold **Ctrl + Win**. A small bar shows you're being recorded. Esc cancels. Every shortcut can be changed on the **Shortcuts** page: any key combo, a single key like Right Ctrl, or a mouse button (Mouse 4/5, middle click), with up to three alternates per action.
2. Release. Audio goes to Groq Whisper (`whisper-large-v3-turbo`) with your dictionary as a spelling hint.
3. A fast LLM (`openai/gpt-oss-20b` on Groq) removes fillers, fixes punctuation, applies self-corrections and writes Hinglish as English.
4. The text is pasted at your cursor (clipboard swap + Ctrl+V, then your old clipboard is restored). "Type out" mode is there for apps that block paste.

Double-tap for hands-free dictation (or press **Ctrl + Win + Space**); press again to finish. **Shift + Ctrl + Win** with text selected edits it by voice. **Alt + Shift + V** pastes your last dictation again.

## Install without building (Windows)

Every push to `main` builds Windows installers in GitHub Actions.

1. Open the repo's **Actions** tab, pick the latest green **Build** run.
2. Download **volopay-voice-windows**, unzip, run the `.msi` (or the `-setup.exe`).
3. Windows may warn about an unknown publisher until code signing is added in Phase 3. Choose **More info → Run anyway**.
4. Yap opens on first launch. Click **Sign in**, approve the computer in your browser, and you are set. (Advanced: use your own Groq API key instead; it is stored in Windows Credential Manager.)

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
| `src/Settings.tsx` | Settings window: General, Dictionary, Snippets, App modes, History, Account (browser sign-in) |

## Privacy

Audio is held in memory, sent once to Groq, and dropped. History is text only and stays on this PC. No key is stored in files.

## Website and server

`server/` is a Cloudflare Worker with a D1 database. It serves:

- `/` the public landing page with the Windows download (`/download/Yap-Setup.exe`, published from the latest successful Build; the old `VolopayVoice-Setup.exe` link still works),
- `/signup` and `/login`: email + password, or **Continue with Google**,
- `/app`: each person's account (stats: words dictated, time saved, speed, streak, apps; personal dictionary and snippets; signed-in computers),
- `/admin` and `/invite/*`: team workspaces. Hidden for now; set the Worker variable `WORKSPACES=1` to bring them back.
- `/connect/CODE`: where people approve the desktop app after clicking **Sign in** in it,
- `/v1/*`: the desktop app API, which proxies speech-to-text and cleanup to Groq so the Groq key never sits on a laptop, and logs usage per person.

There is no visible limit. A hidden fair-use cap of 3,000 minutes a month per person (`FAIR_USE_MINUTES` in `server/src/util.ts`) stops runaway costs.

### Deploying

The **Deploy team server** workflow deploys on every push to `server/` and after every successful Build on `main`. Repository secrets (Settings → Secrets and variables → Actions):

| Secret | Where to get it |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" template, plus D1 Edit permission |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → right-hand side |
| `GROQ_API_KEY` | console.groq.com → API Keys |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional. Google Cloud Console → APIs & Services → Credentials → OAuth client (Web). Redirect URI: `https://<your-worker>/auth/google/callback` |

The desktop app signs in to `https://volopay-voice-api.sandeep-juttuga.workers.dev` by default. Build with `VV_SERVER=https://...` to point it elsewhere.

### Local development

```bash
cd server
npm install
printf 'GROQ_API_KEY=gsk_...\n' > .dev.vars
npx wrangler d1 migrations apply volopay-voice --local
npm run dev      # http://localhost:8787
```

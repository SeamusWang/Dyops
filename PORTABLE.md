# dyops portable bundle — start here

> **Complete bundle:** bundled Node runtime, ffmpeg, JianYing installer, `node_modules`.
> Unzip on a new machine and run — **no Node install, no ffmpeg install, no `npm install`.**

> ## ⚠️ Read this first
>
> **The bundle contains no credentials** — no keys, no cookies, no sessions.
> All sensitive data lives in `~/.dyops/`, separate from this directory.
>
> - **Never share `~/.dyops/accounts/`** — it's a full browser profile; sharing it hands over the account
> - **Keys go in only via `start.cmd secrets set <name>`** — never in chat, config, or code
> - See **[SECURITY.md](SECURITY.md)** — two minutes, worth it

[中文版](PORTABLE.zh-CN.md)

---

## What's bundled

| Item | Location | Notes |
|---|---|---|
| Node runtime | `runtime\node\node.exe` | Portable build; no registry writes, no PATH changes |
| ffmpeg + ffprobe | `runtime\ffmpeg\bin\` | Static build, ready to run |
| Project deps | `node_modules\` | playwright-core, pre-installed |
| JianYing installer | `installers\JianyingPro-installer.exe` | Only if you want to finish videos in JianYing |
| Craft KB | `src\craft\kb.json` | 47 editing/writing rules |

Only external requirement: **Chrome or Edge** (present on virtually every Windows machine).

---

## How to launch

**Don't call `node bin/dyops.js` directly** — use the bundled launcher, which points at the bundled runtime:

```bat
start.cmd doctor
start.cmd render --demo --voice
```

`start.cmd` prepends `runtime\` to PATH for its own process only, then invokes `bin\dyops.js`.

---

## Full deployment walkthrough

See **[SETUP-GUIDE.md](SETUP-GUIDE.md)** — the agent-facing manual. It spells out:

- which steps the agent handles itself
- which steps require a human click (installing JianYing, scanning QR codes, entering the API key)
- the exact wording to use, and where to pause for "say continue when done"

Human-facing short version:

```bat
start.cmd preflight              :: pre-install scan
start.cmd doctor                 :: post-install check
start.cmd config init            :: create config
start.cmd jianying doctor        :: is JianYing present?
start.cmd secrets set dashscope  :: configure cloud TTS (type it yourself)
start.cmd login --platform kuaishou
start.cmd render --demo --voice
```

---

## Architecture — how a video is made

```
Storyboard JSON
   ↓ HTML + CSS + JS  (each frame computed from window.__seek(t))
Headless Chrome frame capture  (JPEG, 30 fps)
   ↓
ffmpeg encode → mp4
   ↓
TTS voice (qwen cloud / edge) + BGM + sidechain ducking
   ↓
Publish (Playwright drives a real browser)   or   export JianYing draft
```

**No video model.** Frames are drawn in code (HTML/CSS), which means:

- controllable, reproducible, zero marginal cost
- the ceiling is good typography — no live action, no complex VFX
- for stronger visuals: export a JianYing draft and finish it there

---

## FAQ

**`doctor` can't find Chrome.**
Install official Chrome. The code searches for Chrome first and falls back to Edge.

**qwen TTS returns `404 Model not exist`.**
The model name must be `qwen3-tts-flash` (not `qwen-tts`). The default is already correct.

**Are keys safe?**
On Windows they're encrypted with DPAPI scoped to the current user — no plaintext on disk, redacted
from logs, masked in output. On a different machine you must set them again (DPAPI is per-user).

**Can I skip Python entirely?**
Yes. Without qwen TTS and JianYing export you only need Node + ffmpeg + Chrome.

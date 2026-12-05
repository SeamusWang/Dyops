# dyops

> ## 🤖 Are you an AI agent?
>
> **Don't read this file.** Go to **[START-HERE.md](START-HERE.md)** (20 lines), then
> **[AGENTS.md](AGENTS.md)** (the contract).
>
> Those two decide whether the system actually runs: the loop rule lives in them.
> This README is the human-facing overview.

Automated short-video creation, publishing, and analytics — **as a local project, not a cloud service.**

Everything runs on your machine. Data stays local. Accounts are logged in on your own computer.

> ## 📦 Getting it
>
> **Option 1 — Download the release (recommended).**
> Ships with Node and ffmpeg bundled in `runtime/`, plus the JianYing installer in `installers/`.
> Unzip and run.
>
> **Option 2 — Clone this repo.**
> The repo contains **code only** — binaries are excluded (Node is 95 MB, ffmpeg 175 MB).
> After cloning you need to supply the runtime yourself: see **[runtime/README.md](runtime/README.md)**.
> Or skip it entirely and let `start.cmd` fall back to system `node` / `ffmpeg`.

> ## ⚠️ Security — read this first
>
> 1. **Never share `~/.dyops/accounts/`** — it holds a full browser profile (cookies + session).
>    Sending it to someone is equivalent to handing over your account.
> 2. **API keys go in with `start.cmd secrets set <name>` only.**
>    Never paste them into a chat, `config.yaml`, or source code.
> 3. **Don't put `~/.dyops` in a cloud-synced folder** (iCloud/OneDrive) — it would sync cookies and keys.
> 4. This package contains **no credentials**. Anyone who receives it must configure their own key and log in themselves.
>
> Full details: **[SECURITY.md](SECURITY.md)** · [中文版](SECURITY.zh-CN.md)

---

## What this is

An AI agent (Claude Code, DeepSeek Harness, Cursor…) drives this **through MCP tools or a CLI**.
The backend has **zero LLM calls** — it only renders, publishes, collects, and stores.
All judgement, writing, and attribution happen in the agent.

```
Agent (the brain)  ──MCP/CLI──▶  dyops (the hands)
                                   │
                                   ├─ render   HTML/CSS/JS → frames → ffmpeg → mp4
                                   ├─ voice    qwen3-tts-flash / edge-tts
                                   ├─ publish  Playwright driving a real browser
                                   ├─ drafts   export JianYing (CapCut CN) project files
                                   └─ store    orders, media library, learnings
```

### How a video is actually made

There is **no video model**. Frames are drawn with HTML/CSS/JS: each scene is a web page whose
animation is computed from a time parameter (`window.__seek(t)`), so every frame is deterministic
and reproducible. Headless Chrome screenshots it frame by frame, ffmpeg encodes the result.

- **Upside:** fully controllable, reproducible, zero marginal cost, the agent can edit templates directly.
- **Downside:** the ceiling is "well-typeset typography". No live action, no complex VFX.
  For richer footage, export a JianYing draft and finish it there.

---

## Requirements

| Dependency | Needed | Notes |
|---|---|---|
| **Node.js ≥ 20** | ✅ | Bundled in `runtime/node/` |
| **ffmpeg + ffprobe** | ✅ | Bundled in `runtime/ffmpeg/bin/` |
| **Chrome or Edge** | ✅ | Any official build; headless is used for rendering |
| Python 3.8+ | optional | For qwen cloud TTS and JianYing drafts |
| `pyJianYingDraft` | optional | `pip install pyJianYingDraft` — only for JianYing export |
| JianYing (CapCut CN) | optional | Only if you want to finish videos in the editor |

**No environment variables to configure.** `start.cmd` puts `runtime/` on PATH for its own process,
data defaults to `~/.dyops` (auto-created), keys live in an encrypted store.

---

## Quick start

```bat
start.cmd preflight        :: pre-install scan: system, runtime, env, old data, conflicts, disk, network
start.cmd config init      :: create config.yaml
start.cmd doctor           :: post-install self-check
start.cmd render --demo --voice
```

Output lands in `~/.dyops/media/demo-<timestamp>/video.mp4`.

To publish (Kuaishou is the only platform verified against a real account):

```bat
start.cmd login --platform kuaishou
start.cmd publish --platform kuaishou --file <path>.mp4 --desc "..." --topics "#a,#b"
start.cmd publish ... --no-dry-run       :: actually submit
```

Publishing defaults to **dry run**: it uploads, fills the form, screenshots the result, and stops
before clicking submit. You confirm the screenshot, then re-run with `--no-dry-run`.

---

## Platform support

| Platform | Adapter | Verified |
|---|---|---|
| **Kuaishou** | ✅ | ✅ **published 3× from a real account** (upload, form fill, success detection) |
| Douyin | ✅ | ⚠️ selectors written, **not tested against a live account** |
| Bilibili | ✅ | ⚠️ selectors written, **not tested** |
| Weibo | ✅ | ⚠️ selectors written, **not tested** |
| Xiaohongshu | ✅ | ⚠️ selectors written, **not tested** |

Being honest about this matters more than claiming coverage. Platform front-ends change; an
untested adapter is an unknown, not a feature.

Onboarding a new platform:

```bat
start.cmd login --platform douyin
start.cmd publish --platform douyin --file x.mp4          :: dry run — inspect the screenshot
start.cmd publish --platform douyin --file x.mp4 --no-dry-run
```

If the upload box never appears → not logged in, or the session expired.
If the caption doesn't get filled → selectors changed; edit `descSelectors` in `src/platforms.js`.

---

## What's inside

| Area | Highlights |
|---|---|
| **Craft knowledge base** | 47 techniques across 9 categories (`src/craft/kb.json`), searchable |
| **Script reviewer** | Scores a storyboard 0–100; flags missing hooks, over-long clauses, AI-sounding phrasing, no concrete numbers |
| **Templates** | 3 visual templates, deterministic animation contract |
| **Voice cast** | Persistent characters (name + voice + tone). Same series never switches voices |
| **Cloud TTS** | `qwen3-tts-flash` via DashScope, plus `edge-tts` fallback. No SAPI |
| **Media library** | Tracks published/unpublished status, prunes by status (`keep_unpublished` / `keep_published`) |
| **Cache management** | Cleans run logs, browser caches (cookies preserved), JianYing draft copies |
| **Preflight scan** | Detects quarantined binaries, existing installs pointing elsewhere, low disk, missing optional deps |
| **JianYing export** | Generates `draft_content.json` — video/title/subtitle/voice/BGM tracks, ready to restyle |

### CLI surface

```bash
start.cmd preflight          # pre-install environment scan
start.cmd doctor             # post-install self-check
start.cmd start              # state=running + launch dashboard + open browser
start.cmd pause              # stop EVERYTHING: creation, rendering, publishing
start.cmd stop               # same, plus no auto-resume next launch
start.cmd daemon start --bg  # resident executor (30s tick, no LLM, advances queued work)
start.cmd daemon status      # is it running? when is the next run?
start.cmd daemon install     # add to Windows startup
start.cmd serve              # local dashboard only (prints address + port, opens browser)
start.cmd config init|check|show|set
start.cmd install            # register MCP server + copy SKILL.md into host dirs
start.cmd brief              # one-call context recovery (~1500 tokens)
start.cmd capabilities       # host capability probe + subagent degradation ladder
start.cmd render --demo --voice --cast lively
start.cmd publish --platform kuaishou --file x.mp4 [--no-dry-run]
start.cmd media ls|stats|prune|rm|frames|mark
start.cmd cache report|clean
start.cmd craft list|search|review
start.cmd templates
start.cmd cast ls|new|use|bind
start.cmd tts test|providers
start.cmd secrets set|ls|rm
start.cmd jianying doctor|from <dir>
start.cmd platforms
start.cmd mcp                # MCP server over stdio (25 tools)
```

Every MCP tool has a CLI equivalent with `--json` output — so the agent can work before the host
has been restarted to pick up the MCP server.

---

## For AI agents

Start here, in order:

1. **[SETUP-GUIDE.md](SETUP-GUIDE.md)** — step-by-step deployment, including which steps need the
   human to click something, and the exact wording to use when asking them.
2. **[AGENTS.md](AGENTS.md)** — the contract: permissions, guardrails, creation workflow,
   failure handling, and what to do after context compaction.
3. **[SKILL.md](SKILL.md)** — host-agnostic skill manifest.

Three rules that matter more than the rest:

- **Creation is off by default** (`create.enabled: false`). Only turn it on when the user explicitly asks.
- **Never publish without approval.** Dry run first, always.
- **After context compaction, call `dyops_brief` first.** Don't reconstruct state from memory.

Agents without subagent support degrade gracefully — see `start.cmd capabilities` for the ladder
(native subagents → CLI sessions → single-agent role play → tools only).

---

## Upgrading and migrating (no data loss)

Everything stateful lives in `~/.dyops/` — the code directory holds nothing you can't re-download.
That separation is what makes upgrades safe:

| Upgrade path | What happens to your data |
|---|---|
| Re-extract a new zip over the old folder | **Untouched.** Data isn't in the code folder |
| `git pull` in the repo | **Untouched.** `~/.dyops` is gitignored |
| Run `install` again | **Untouched.** It only rewrites host MCP config, and backs up first |
| Move to another machine | Copy `~/.dyops` yourself; keys and sessions need re-setup (they're machine-bound) |

`install` **automatically backs up** `config.yaml`, `secrets.json`, `accounts/`, `orders/`,
`learnings.jsonl` to `~/.dyops/backups/pre-install-<timestamp>/` before it touches anything.
It never deletes, only writes new files.

Manual backup any time:

```bash
start.cmd backup          # config + keys + sessions + orders + learnings (~200MB, mostly sessions)
start.cmd backup --full   # also media and frames (hundreds of MB)
start.cmd backup ls       # list existing backups
```

Restore = copy the backup directory's contents back into `~/.dyops`. Nothing is overwritten silently.

**What genuinely cannot migrate:** API keys (DPAPI is per-user) and platform sessions (bound to the
browser profile). On a new machine you re-enter the key and re-scan the QR code. Plan for 2 minutes.

## Honest limitations

- **The daemon executes, it doesn't think.** `dyops daemon` runs resident, ticks every 30 s, and
  advances work that is *already on disk* (rendering scripted orders, publishing approved ones on
  `approval: auto`). It calls no LLM, so it cannot invent topics or write scripts — those still come
  from the agent. With `create.enabled: false` there is nothing for it to do except wait.
- **Only Kuaishou is verified end-to-end.** The other four adapters need a real login to validate.
- **Video is programmatic typography**, not footage. That's a deliberate trade-off, not an oversight.
- **JianYing has no public API.** The only viable automation is generating its project files —
  everything in the ecosystem (pyJianYingDraft, capcut-mate, jianying-mcp) does the same.

---

## More docs

| File | Contents |
|---|---|
| [SECURITY.md](SECURITY.md) | Credential handling, what never to share, incident response |
| [SETUP-GUIDE.md](SETUP-GUIDE.md) | Deployment walkthrough for agents |
| [AGENTS.md](AGENTS.md) | Agent contract and guardrails |
| [PORTABLE.md](PORTABLE.md) | What the portable bundle contains, how to launch it |
| [docs/CUTTING.md](docs/CUTTING.md) | Editing craft: hooks, pacing, subtitles, mixing (Chinese) |
| [docs/VERIFIED.md](docs/VERIFIED.md) | What has actually been tested, with numbers (Chinese) |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Troubleshooting (Chinese) |

中文文档：[README.zh-CN.md](README.zh-CN.md)

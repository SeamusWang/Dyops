# Deployment guide (for agents)

> **Note on language:** the CLI currently prints its output in Chinese. Quoted strings below
> (e.g. `环境干净`, `内置`) are verbatim program output — don't translate them when matching.

> Goal: get this running on a new machine. **Do everything you can yourself** —
> only stop for steps that require a human to click, and say exactly where to click.

> ## ⛔ Security red lines (violating these causes real damage)
>
> 1. **Default to letting the user type the key themselves**: `start.cmd secrets set dashscope`.
>    If they'd rather hand it to you, **ask first, warn that the chat history keeps it**, and write it
>    with `--stdin` (never as a command-line argument). See step 5.
> 2. **Never read, copy, or package `~/.dyops/accounts/`** — it's a full browser profile
>    (cookies + session). Sending it to anyone hands over the account.
> 3. **Never suggest putting `~/.dyops` in a cloud-synced folder.**
> 4. Redact keys if you see them in logs, screenshots, or errors — don't quote them back.
>
> See `SECURITY.md` in this package. **Say these three things during your first conversation
> whenever keys or accounts come up.**

> **No environment variables needed.**
> Node and ffmpeg come from the bundled `runtime\` (`start.cmd` handles it), the data directory
> defaults to `~/.dyops` (auto-created), and the API key is encrypted via `secrets set`.
> Mention `DYOPS_HOME` only if the user asks how to relocate the data directory.

[中文版](SETUP-GUIDE.zh-CN.md)

---

## 1. Who does what

| Task | Who | Notes |
|---|---|---|
| Check Node / ffmpeg | **you** | `start.cmd preflight` — bundled, usually passes |
| Create / validate config | **you** | `start.cmd config init` / `config check` |
| Register MCP with the host | **you** | `start.cmd install` (host restart required afterwards) |
| Launch the JianYing installer | **you** | `Start-Process installers\JianyingPro-installer.exe` |
| **Complete the JianYing install wizard** | **user** | Requires clicking Next/Install — you can't |
| Change JianYing's draft storage location | **user (optional)** | Manual only, see step 4 |
| Set the API key | **user** | Have them type the command; **never in chat** |
| Scan a QR code to log in | **user** | You open the window, they scan |
| Render / publish | **you** | Fully automated |

---

## 2. Standard flow

### Step 0 · Pre-install scan (you, 30 seconds)

**Scan before installing.** This catches three classes of problem up front: quarantined runtime
binaries, existing data or install conflicts, and disk/permission issues.

```bat
cd <bundle dir>
start.cmd preflight
```

Three possible verdicts:

| Verdict | Meaning | What to do |
|---|---|---|
| `环境干净` (clean) | all green | continue |
| `N 项提醒` (N warnings) | installable | continue, handle warnings later |
| **`N 项阻塞` (N blockers)** | real blockers | **stop**, fix them first |

It checks: system specs; whether the bundled runtime actually executes (catches antivirus
quarantine before it bites during rendering); environment variables (`DYOPS_HOME`, proxies, key
presence — presence only, values never printed); existing data in `~/.dyops`; whether host configs
already point at a different install; free disk and write permission; optional dependencies
(Python, pyJianYingDraft, edge-tts, JianYing); and network reachability for all five platforms plus
cloud TTS (`--no-net` to skip).

`install` runs the same scan automatically and refuses to proceed on blockers.

### Step 1 · Self-check (you)

```bat
start.cmd doctor
```

Division of labour: **preflight covers "any traps before installing", doctor covers "can it run now".**

You want `Node.js (内置)` and `ffmpeg (内置)` both ✓.
If ffmpeg is missing, `runtime\ffmpeg\bin\ffmpeg.exe` was deleted or quarantined — tell the user to re-extract.

### Step 1.5 · Install into the agent you are running in

**Skill first. MCP is optional.**

Almost every agent platform extends itself by dropping a folder containing `SKILL.md` into a skills
directory (named `skills`, `rules`, `memories` or `prompts` depending on the app). That mechanism is
universal; MCP is not. So install the skill, and treat MCP as a bonus.

```bat
:: 1. which skill directories exist on this machine? (found by shape, not by app name)
start.cmd skill where

:: 2. install into all writable ones (skips platform built-ins)
start.cmd skill install --auto

:: or pick one explicitly
start.cmd skill install --dir "<that dir>\dyops"
```

The skill teaches the CLI, so **it works whether or not the host supports MCP**. Nothing is lost:
every tool has a CLI twin that prints the same JSON.

If you also want native MCP tool calls in that host:

```bat
start.cmd register --config <that host's mcp config> --skill-dir "<that dir>\dyops"
```

`register` auto-detects JSON / TOML / cordis-YAML, merges without clobbering, backs up the original,
and **verifies with a real MCP handshake**. It never guesses where your config is — you tell it.

| Situation | What to do |
|---|---|
| Host speaks MCP | `skill install` + `register --config <path>` |
| Host has skills but no MCP | `skill install` only — fully functional via CLI |
| Neither | run `start.cmd <command>` directly from a shell; output is identical JSON |

Never edit an MCP config by hand, and never claim success without seeing `✓ 验证通过 · 26 个工具`.

### Step 2 · Config (you)

```batstart.cmd config init
start.cmd config check
```

Fix whatever `check` complains about. **Usually nothing is needed** — the defaults work.

> Don't mention "environment variables", "PATH", or "config file paths" to the user.
> If they didn't ask, those concepts don't exist.

### Step 3 · JianYing (branching)

**First determine whether it's installed:**

```bat
start.cmd jianying doctor
```

- Prints a draft directory → **installed, skip to step 4**
- Says "not found" → continue below

**If not installed, do this:**

1. Ask once:
   > This machine doesn't have JianYing (CapCut CN) installed. It's what we use to restyle videos —
   > swap templates, change music, add effects. The installer is at
   > `installers\JianyingPro-installer.exe`, about 5 minutes.
   > Want me to open it for you? (Say "continue" when it's done.)

2. If they agree, launch it yourself:

```powershell
Start-Process -FilePath "<bundle dir>\installers\JianyingPro-installer.exe"
```

3. **Then stop and wait.** Don't try to click through it:
   > The installer window is open — click through it (usually just "Install").
   > I can't click for you there. **Say "continue" when it's done.**

4. When they say continue, re-run `start.cmd jianying doctor` to confirm the draft directory exists.

### Step 4 · JianYing storage location — **ask, don't just mention**

JianYing puts drafts on the **system drive by default**:

```
C:\Users\<you>\AppData\Local\JianyingPro\User Data\Projects\com.lveditor.draft
```

Drafts are big (a few hundred MB each once you add material), and this folder is on C:.
The program reads this path dynamically, so **either choice works** — it's about disk space, not function.

**Ask once, with the actual path and a recommendation:**

> JianYing is installed. One setting worth changing:
>
> Its drafts go to `C:\Users\<you>\AppData\Local\JianyingPro\User Data\Projects\com.lveditor.draft`
> by default — that's your system drive, and drafts get large (a few hundred MB each once you add footage).
>
> Want to move it to a roomier drive? JianYing → gear icon (top right) → 草稿位置 → pick D: or similar.
> Takes 30 seconds. **Or leave it — it works either way**, C: just fills up over time.
>
> Either way, say "continue" when you're done and I'll move on.

Then call `start.cmd jianying doctor` again and report the path you detect, so the user can confirm it matches.

Don't block on this. If they say "leave it", move on immediately.

### Step 5 · API key — **ask which way they prefer**

There are two legitimate paths. **Ask, don't assume.** Default to suggesting path A, but let them choose.

**Ask once:**

> For the qwen voice (cloud TTS), I need a DashScope API key. Two ways to set it:
>
> **A. You type it yourself (recommended)** — I give you one command, you paste it, it never
> appears in our chat.
> **B. You paste it here and I'll store it for you** — faster, but the key will sit in this
> conversation's history, so you should rotate it afterwards.
>
> Which would you rather do?

#### Path A — the user sets it themselves (preferred)

```bat
cd <bundle dir>
start.cmd secrets set dashscope
```

> Paste the key and press Enter (input stays hidden). It's encrypted for your Windows user;
> commands and logs only ever show a masked version.

#### Path B — the user hands you the key

If they choose this, do the following and **say the caveat out loud first**:

> Fine — paste it and I'll write it straight into the encrypted store. One thing to know:
> it will stay in this chat's history, so treat it as exposed and regenerate it in the DashScope
> console when we're done. I'll never echo it back.

Then write it **without letting it appear in a command line, a file, or your own output**:

```powershell
# The key is read from stdin — it never becomes a process argument
$key | start.cmd secrets set dashscope --stdin
```

Rules for you in path B:

- ❌ Don't repeat the key back, not even partially
- ❌ Don't put it in `config.yaml`, a script, or a temp file
- ❌ Don't use `secrets set dashscope <key>` — command-line arguments show up in process listings
- ✅ Use `--stdin`, and afterwards print only the mask that the command returns

#### Verify either way

```bat
start.cmd tts providers
```

Seeing `dashscope` means it's set. Then a quick audible check:

```bat
start.cmd tts test
```


> Without a key it still works: it falls back to `edge` (free neural voices, less emotional range).
> If neither is available, skip voice-over entirely — **never degrade to robotic SAPI**.

### Step 6 · Log in to the platform you'll publish to (they scan, you open the window)

```bat
start.cmd login --platform kuaishou
```

A browser opens with a QR code:

> A QR code is up in the browser — scan it with your phone. I'll continue automatically.

**Never use headless mode for login.** Headless triggers CAPTCHAs.

### Step 7 · Render a sample (you)

```bat
start.cmd render --demo --voice
```

Produces a 12–20 second clip. Give the user the mp4 path and ask them to look and listen.

### Step 8 · Publish (you, dry run by default)

```bat
start.cmd publish --platform kuaishou --file "<mp4 from step 7>" --desc "..." --topics "#a,#b"
```

Default is dry run: **it uploads, fills the form, screenshots, and stops before submit.**
Show the screenshot. When they approve, re-run with `--no-dry-run`.

### Step 9 · Dashboard (local web UI)

```bat
start.cmd start          :: sets state=running AND launches the dashboard, opening your browser
start.cmd serve          :: launch the dashboard only (no state change)
start.cmd serve --port 7788   :: pin the port
start.cmd serve --stop   :: stop it
```

On launch it prints the real address and port — **always tell the user both**, e.g.:

```
✓ 看板已启动  http://127.0.0.1:7788
  端口 7788 · 只绑本机 127.0.0.1 · 关闭窗口即停止
```

Then it opens the default browser automatically. If the browser doesn't appear (headless machine,
locked session), give the user the URL and port to paste manually — don't retry blindly.

The dashboard shows: current state, today's quota (create/render/publish/budget), unpublished
backlog, total local footprint, recent renders — plus three buttons: **Start / Pause everything / Stop**.

### Step 10 · Handover (state the limits plainly)

Run this first:

```bat
start.cmd capabilities
```

It prints the degradation ladder (L1 native subagents → L2 CLI sessions → L3 single-agent role play → L4 tools only).

Then tell the user (verbatim is fine):

> It's set up. Current state:
>
> - **MCP tools**: written into <host name>'s config, but **that app must be restarted** before the
>   tools appear. Until then I can work through the CLI.
> - **Dashboard**: `start.cmd serve` prints the address and port and opens your browser.
> - **Skill manifest**: copied to `<path>` (some hosts ignore it — fine, the tool descriptions carry
>   the same guidance).
> - **Subagents**: can't be installed — they're a capability of your agent app (Claude Code's Task,
>   DSH's subagent). If yours doesn't have them, I'll do the roles one at a time; same result, slower.
> - **Pause means everything stops**: no creation, no rendering, no publishing. Not just publishing.
> - **Scheduling**: `start.cmd daemon start --bg` runs a resident executor (30 s tick, no LLM).
>   `start.cmd daemon install` adds it to Windows startup. It only advances work already on disk,
>   so it can't create new videos by itself.
> - **Context compaction**: doesn't lose data. One `dyops_brief` call restores the full picture.

---

## 3. Phrasing (copy these)

**Opening:**
> Let me run a quick environment check — about a minute.

**When a step needs them:**
> This part needs you: <exactly where to click>. Say "continue" when you're done and I'll pick it up.

**Never say:**
- ❌ "Please configure the PATH environment variable"
- ❌ "Please install ffmpeg and make sure it's on PATH"
- ❌ Five things at once

---

## 4. Common traps

| Symptom | Action |
|---|---|
| `doctor` can't find ffmpeg | Check whether `runtime\ffmpeg\bin\` was quarantined; re-extract |
| `start.cmd` flashes and closes | Run it from an interactive cmd to see the error |
| JianYing installed but `jianying doctor` can't find it | JianYing creates its draft dir on **first launch** — have the user open it once |
| qwen returns `404 Model not exist` | Model must be `qwen3-tts-flash`; `qwen-tts` does not exist |
| Publish returns `NEED_LOGIN` | Session expired — re-run `login --platform <id>` |
| Rendering is slow | Confirm it's using the bundled Node (`doctor` marks it 内置); 30 fps should take under a minute |

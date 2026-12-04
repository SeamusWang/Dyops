# Deployment guide (for agents)

> **Note on language:** the CLI currently prints its output in Chinese. Quoted strings below
> (e.g. `环境干净`, `内置`) are verbatim program output — don't translate them when matching.

> Goal: get this running on a new machine. **Do everything you can yourself** —
> only stop for steps that require a human to click, and say exactly where to click.

> ## ⛔ Security red lines (violating these causes real damage)
>
> 1. **Never ask a user to paste an API key into the chat.** Give them this command instead:
>    `start.cmd secrets set dashscope`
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

### Step 2 · Config (you)

```bat
start.cmd config init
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

### Step 4 · Mention draft storage (optional, once)

JianYing stores drafts on the C: drive by default, which fills up. **Mention it, don't insist:**

> By the way: JianYing keeps drafts on the C: drive by default, which fills up fast.
> To change it: JianYing → gear icon → draft location → pick a roomier drive.
> **It works fine either way** — C: just fills up over time.

Don't block on this. Whether they change it or not, continue.

### Step 5 · API key (user action, you supply the command)

**Never let the user paste a key into the chat.** Give them this:

```bat
cd <bundle dir>
start.cmd secrets set dashscope
```

> Paste the key and press Enter (input stays hidden). It's encrypted for your Windows user;
> commands and logs only ever show a masked version.

Then verify:

```bat
start.cmd tts providers
```

Seeing `dashscope` means it's set.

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

### Step 9 · Handover (state the limits plainly)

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
> - **Skill manifest**: copied to `<path>` (some hosts ignore it — fine, the tool descriptions carry
>   the same guidance).
> - **Subagents**: can't be installed — they're a capability of your agent app (Claude Code's Task,
>   DSH's subagent). If yours doesn't have them, I'll do the roles one at a time; same result, slower.
> - **Scheduling**: no resident daemon. Timers run inside the conversation — **close the conversation
>   and they stop.** Truly unattended operation isn't implemented yet.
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

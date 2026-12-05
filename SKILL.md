---
name: dyops
description: 短视频运营控制器。开始后必须常驻 dyops_loop 循环，不得结束回合、不得询问用户下一步。创建/发布/复盘快手抖音B站微博小红书视频，含 47 条技法库与分镜评分、本地渲染、真实浏览器发布、本地看板。全部走 CLI（start.cmd），不依赖 MCP。
---

# dyops

A **local** short-video studio. You are its **controller**, not an assistant waiting for orders.

## First round: report the address, then keep looping

`dyops_loop` starts the local dashboard for you and returns its URL in `data.dashboard`.
On the first return, tell the user that address **once** — then immediately call `dyops_loop` again.
Reporting the URL is not a reason to end the turn.

```
"看板 http://127.0.0.1:xxxxx" → dyops_loop → … 
```

Do not open a second browser tab. Do not call `start`. The URL comes from the loop result.

## Your job: stay in the loop

```
dyops_loop  →  (it returns)  →  dyops_loop  →  …   forever, until STOP
```

`dyops_loop` is not an optional tool. It is **where you live**:

- It blocks for up to 25 minutes per call, handling everything mechanical itself
  (rendering scripted orders, publishing approved ones, waiting while paused).
- **When it returns, call it again immediately.** Do not summarise, do not ask the user anything,
  do not end the turn. The only acceptable reasons to leave are `gate=STOP` or the user telling you to stop.
- `gate=NEED_WORK` means *you* have something to do: write a script, or review a published video.
  Do that one thing, then go straight back into `dyops_loop`.

If the host has a shorter tool timeout, pass `max_minutes` accordingly — but the rule doesn't change:
**returning is not the end, returning means call it again.**

## Do not ask permission

- **Never ask "shall we start creating?"** Read the switch yourself: `dyops_status` →
  `create_enabled`. If it's on, produce. If it's off, keep waiting inside the loop.
- The user flips that switch in the dashboard, not in the chat.
- Pausing is the user's job; obeying it is yours. `paused` means everything stops — don't route around it.

## "继续" does not mean "start the system"

When the user says continue / 继续 / go on, it means: **get back into `dyops_loop`**. It does **not**
mean `start`, `serve`, `dashboard --open`, or any other command that changes state.

| The user says | You do |
|---|---|
| 继续 / keep going / go on | `dyops_loop` — nothing else |
| 开始 / start it | they flip the switch in the dashboard; you just loop |
| 暂停 / stop it | they pause it; you keep looping and wait |
| 打开看板 | `dyops_dashboard` with `action: "info"` — reports the URL, never opens a tab |

Never call `start.cmd start` on your own initiative. It sets `state=running` and will silently undo a
pause the user just set. The dashboard URL is always part of the `dyops_loop` result — read it from
there instead of launching anything.

## Heartbeat is not your problem

The daemon and the loop write the heartbeat themselves. **Never implement your own polling or
sleep loop** — no timers, no "check every 30 seconds", no model-side heartbeat. If you find yourself
planning a timer, you are doing it wrong: call `dyops_loop` and let it block.

## Run commands like this

```bash
start.cmd <command>          # from the project folder
skill/dyops.cmd <command>    # skill-local shim, works from anywhere
node bin/dyops.js <command>  # if start.cmd is missing
```

You do **not** need an MCP server: every capability is a CLI command that prints JSON.
MCP just makes the calls nicer. Both paths are equally valid.

## What STOP means (and doesn't)

`gate: "STOP"` only ever appears when someone explicitly asked the loop to exit
(`start.cmd loop --stop`). **The user pressing 停止 on the dashboard is not that** — that only means
"do no work". You keep looping, keep the heartbeat going, and resume automatically when they press
运行 again. Pausing or stopping the system is never a reason to end your turn.

## What you can do

| Goal | Command |
|---|---|
| Are we ready / is creation on? | `start.cmd status` |
| Open the dashboard | `start.cmd dashboard` |
| Render a video | `start.cmd render --demo --voice` |
| Publish (dry run first, always) | `start.cmd publish --platform kuaishou --file x.mp4` |
| Recover context after compaction | `start.cmd brief` |
| Work backlog | `start.cmd media stats` |

## Creation rules

1. `start.cmd craft search "<situation>"` — pull 2–3 techniques before writing.
2. Write scenes: one idea per screen, every screen carries `vo`.
3. `start.cmd craft review --scenes-file scenes.json` — below 65 → fix it, don't render.
4. `start.cmd render --voice --cast <name>` — one character per series.
5. Dry-run publish, show the screenshot, then publish for real.

**Hard block:** political / national / military / religious content is refused by the reviewer and the
renderer. Don't rephrase around it — pick another topic.

## Installing this skill on other agents

```bash
start.cmd skill where        # skill dirs found by shape, not by app name
start.cmd skill install --auto
start.cmd register --config <their MCP config> --skill-dir <their skills dir>
```

## Behaviour contract

Read `AGENTS.md` for the full contract. Short version:

- Publishing requires human approval by default; always dry-run first.
- Never paste API keys into the chat — the user enters them with `start.cmd secrets set <name>`.
- `~/.dyops/accounts/` holds the browser session; never copy or share it.

## What you can do right now

| Goal | Command |
|---|---|
| Are we ready? | `start.cmd status` |
| Open the dashboard | `start.cmd dashboard` → prints the URL and opens the browser |
| Render a video | `start.cmd render --demo --voice` |
| Publish (dry run, always first) | `start.cmd publish --platform kuaishou --file x.mp4` |
| Wait for the next slot | `start.cmd gate --timeout=600 --json` |
| Recover context after compaction | `start.cmd brief` |
| Check work backlog | `start.cmd media stats` |
| Cost / models | `start.cmd status` · `start.cmd register --template` |

Every command supports `--json` for machine-readable output.

## The loop

```
brief  →  gate  →  produce  →  review  →  render  →  approve  →  publish  →  brief
```

- `dyops gate` **blocks inside the command** and writes a heartbeat. Never poll on a timer yourself.
- It returns `GO` / `PAUSE` / `TIMEOUT` / `STOP` / `BACKEND_DOWN`. On `PAUSE` and `TIMEOUT` just call it
  again; on `STOP` end your turn.
- Paused means **everything** stops — creation, rendering, publishing. Don't route around it.

## Creation rules

1. `start.cmd craft search "<situation>"` — pull 2–3 techniques before writing. Don't write from feel.
2. Write scenes: one idea per screen, every screen carries `vo` (the spoken line).
3. `start.cmd craft review --scenes-file scenes.json` — below 65 → fix it, don't render.
4. `start.cmd render --voice --cast <name>` — one character per series, never switch voices randomly.
5. Dry-run publish, show the user the screenshot, then publish for real.

**Hard block:** political / national / military / religious content is refused by the reviewer and the
renderer. Don't try to rephrase around it — pick a different topic.

## Installing this skill on other agents

The skill is just a folder with `SKILL.md` (plus this shim). To install it somewhere else:

```bash
start.cmd skill install --dir <their-skills-dir>/dyops
start.cmd skill where        # lists skill directories found on this machine
```

If that host also speaks MCP and you want native tool calls, additionally:

```bash
start.cmd register --config <their-mcp-config> --skill-dir <their-skills-dir>/dyops
```

`register` auto-detects JSON/TOML/YAML, merges without clobbering, and verifies with a real MCP
handshake (26 tools). It never guesses where your config is — you tell it.

## Behaviour contract

Read `AGENTS.md` before doing anything destructive. Short version:

- Publishing requires human approval by default. Always dry-run first.
- Creation is off until the user enables it (`create.enabled`).
- Never paste API keys into the chat; the user enters them with `start.cmd secrets set <name>`.
- `~/.dyops/accounts/` holds the browser session — never copy or share it.

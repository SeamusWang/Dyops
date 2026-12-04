---
name: dyops
description: Create, publish, and analyze short videos on Kuaishou, Douyin, Bilibili, Weibo and Xiaohongshu. 47-entry craft knowledge base with storyboard scoring, local rendering, real-browser publishing, and a local dashboard. Everything is driven through the dyops CLI — no MCP server required.
---

# dyops

A **local** short-video studio. The agent thinks; dyops executes; the dashboard shows.

You do **not** need an MCP server for this skill to work. Every capability is a CLI command that
prints JSON. MCP is a nice-to-have, not a prerequisite.

## ⚠️ The one rule that makes this work

**Every time you finish an action, call the gate again. Do not idle, do not poll, do not chat in between.**

If MCP tools are available:

```
dyops_gate  →  work  →  dyops_gate  →  work  →  dyops_gate …
```

If MCP is not available, the same loop through the shell:

```
start.cmd gate --timeout=45 --json
```

The gate **blocks inside the call** and writes a heartbeat for you. It returns one of:

| Return | What you do |
|---|---|
| `GO` | Do the next unit of work, then call the gate again |
| `PAUSE` | The user paused. Call the gate again, unchanged. Say nothing |
| `TIMEOUT` | Nothing happened. Call the gate again, unchanged. Say nothing |
| `STOP` | End the turn. No summary, no tool calls |
| `BACKEND_DOWN` | Run `start.cmd doctor`, then tell the user and stop |

Never implement your own polling loop with sleeps. Never leave a session idle without a pending gate
call — that is exactly the failure mode where the system looks alive but does nothing.

Host has a short tool timeout? Use `dyops_ping` (or `start.cmd status --json`) between gates: it is
an instant heartbeat, but it does not wait. Waiting is still the gate's job.

## Run commands like this

```bash
# from the project folder
start.cmd <command>

# or with the skill-local shim (works from anywhere)
skill/dyops.cmd <command>
```

If `start.cmd` is unavailable, `node bin/dyops.js <command>` is the same thing.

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

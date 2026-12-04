---
name: dyops
description: Create, publish, and analyze short videos on Douyin, Kuaishou, Bilibili, Weibo and Xiaohongshu. Includes a 47-entry editing and copywriting knowledge base with storyboard scoring. This is a local project, not a hosted service — deploy it first by following SETUP-GUIDE.md.
---

# dyops

Automated short-video creation, publishing, and analytics.

## Installing into yourself — three steps, no platform list

**dyops does not keep a list of supported agent apps.** It can't — there are too many, and they change.
Instead, you (the agent) tell it one fact: *where your MCP config lives*. You know that, or your user
does, or your own settings page shows it.

```bash
# 1. does the CLI already work? if yes, dyops is usable RIGHT NOW, no install needed
start.cmd status

# 2. if you know your MCP config path, register into it (format auto-detected: JSON / TOML / YAML)
start.cmd register --config <your-mcp-config-path> --skill-dir <your-skills-dir>

# 3. if you don't know the path, print the snippets and paste them yourself
start.cmd register --template
```

`register` merges (never overwrites), backs up the original, and then **verifies by launching the
server and doing an `initialize` + `tools/list` handshake**. You only report success when you see:

```
✓ 验证通过 · 26 个工具
```

Anything else is a failure — say so, don't claim it worked.

Optional shortcut: `start.cmd bootstrap` tries to detect the app you're running inside from the OS
process tree. If it recognises it (DSH, Claude Code, Cursor, Trae, Windsurf, VS Code), it writes the
config and skill for you. If it does **not** recognise it, it exits with code 2 and tells you to use
`register --config` — it will not guess a location, because a wrong guess is worse than no install.

**Deployment needs exactly three human actions**: entering the API key, scanning a QR code, restarting the host app.

## After installing

1. Read `AGENTS.md` — permissions, guardrails, creation workflow
2. `start.cmd dashboard` to bring up the local UI (or `dyops_dashboard` if MCP is live)
3. Start the loop with `dyops_gate` — it blocks inside the tool and writes a heartbeat for you.
   **Never poll on a timer from your side.**

## Zero-MCP mode

If your host has no MCP at all, nothing is lost: every tool has a CLI twin that prints the same JSON
(`start.cmd status --json`, `render --json`, `publish --json`, `gate --json`, …). The tool contracts
in `AGENTS.md` apply unchanged — you just call them through the shell.

## Creation order (don't skip)

```
dyops_craft(search)   → pull 2–3 techniques
write scenes          → one idea per screen, include `vo` spoken lines
dyops_craft(review)   → score < 65 means fix it, don't render
dyops_render(voice:true) → line length determines each screen's duration
dyops_publish(dry_run)   → inspect screenshot → then publish for real
```

**The knowledge base has 47 entries**: hooks 5, structure 6, pacing 6, subtitles 5, visuals 6,
audio 5, endings 4, platform 4, copywriting 6.
Don't write from feel — when unsure, call `dyops_craft({action:"search", query:"..."})`.

## After deployment

- Start every session with `dyops_brief` (~1500 tokens) to restore context
- Wait with `dyops_gate` — **never poll**
- Every tool returns `flow.next`; follow it: `continue` / `gate` / `stop` / `heal`
- On `STOP`, end the turn. Don't summarise.

## Hard constraints

- Creation / publishing / rendering have hard quotas; over-quota calls are rejected — don't route around them
- Publishing requires human approval by default
- Never bypass CAPTCHAs; never auto-reply to comments
- Music: reference trending charts only — **never download copyrighted audio**
- Memory lives on disk (`learnings.jsonl` / `orders/`), not in your context
- Credentials: the user enters keys via `secrets set`. Never ask for a key in the chat.

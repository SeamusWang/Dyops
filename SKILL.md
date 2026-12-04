---
name: dyops
description: Create, publish, and analyze short videos on Douyin, Kuaishou, Bilibili, Weibo and Xiaohongshu. Includes a 47-entry editing and copywriting knowledge base with storyboard scoring. This is a local project, not a hosted service — deploy it first by following SETUP-GUIDE.md.
---

# dyops

Automated short-video creation, publishing, and analytics.

## First use — one command installs everything

Behind this skill is a **local project**, not a set of remote tools. To install it **into the agent you
are running in right now**, run exactly one command:

```bash
start.cmd bootstrap
```

(or, if `start.cmd` is missing: `node bin/dyops.js bootstrap`)

It does not need you to know anything about MCP paths or skill directories:

1. Walks the process tree to find **the app you are running inside** (its real `.exe`)
2. Derives that app's config file + format (JSON `mcpServers`, or cordis YAML for DSH)
3. Writes the MCP entry **and** copies `SKILL.md` into that app's skill/rules dir
4. **Verifies by actually starting the MCP server and doing a `tools/list` handshake** — it only
   reports success if tools come back

Output looks like:

```
宿主     DeepSeek Harness
依据     D:\App\DeepseekHarness\DeepSeek Harness.exe
配置     已写入  ~/.dsh/profiles/desktop/cordis.patch.yml
技能     已放 1 处  ~/.dsh/skills/dyops/SKILL.md
验证     通过 · MCP 握手成功，26 个工具
```

If verification fails, **do not claim it worked** — report the failure line to the user.

Then read `AGENTS.md` for your permission boundaries and creation workflow, and start looping with
`dyops_gate`.

**Deployment needs exactly three human actions**: entering the API key, scanning a QR code, restarting the host app.

## If the host is not recognised

`bootstrap` falls back to writing under `%APPDATA%\<app name>\User\mcp.json` plus the project's
`.agent-skills/`, and marks the host as "unrecognised". In that case:

```bash
start.cmd install --probe     # list files on this machine that already look like MCP configs
start.cmd install --guide     # print a copy-paste recipe with this machine's real paths
start.cmd install --target <that file> --format json --skill-dir <dir>
```

There is no such thing as an "unsupported host" — if it speaks MCP, these three commands can install
into it. If it doesn't speak MCP at all, every tool still has a CLI equivalent that returns the same JSON.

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

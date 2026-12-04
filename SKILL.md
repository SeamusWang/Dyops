---
name: dyops
description: Create, publish, and analyze short videos on Douyin, Kuaishou, Bilibili, Weibo and Xiaohongshu. Includes a 47-entry editing and copywriting knowledge base with storyboard scoring. This is a local project, not a hosted service — deploy it first by following SETUP-GUIDE.md.
---

# dyops

Automated short-video creation, publishing, and analytics.

## First use — this needs deploying

Behind this skill is a **local project**, not a set of remote tools. On first use you must deploy it:

1. Read `README.md`, follow the **"For AI agents"** section and `SETUP-GUIDE.md` step by step
2. Read `AGENTS.md` for your permission boundaries, guardrails, and creation workflow
3. Once deployed you'll have `dyops_*` MCP tools (25 of them)

**Deployment needs exactly three human actions**: entering the API key, scanning a QR code, restarting the host app.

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

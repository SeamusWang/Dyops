# START HERE — agent

> If you are an AI agent and you just opened this folder: **stop and read this file first.**
> It is 20 lines. Everything else can wait.

## 0. What this is

A **local** short-video studio. You drive it through a CLI (`start.cmd <command>`), which returns JSON.
An MCP server is optional. Nothing runs in the cloud.

## 1. Install it into yourself (one command)

```bat
start.cmd skill where           :: which skill dirs exist on this machine
start.cmd skill install --auto  :: install the skill into all writable ones
```

Want native MCP tools too? Then:

```bat
start.cmd register --config <your mcp config path> --skill-dir <your skills dir>\dyops
```

`register` auto-detects JSON / TOML / cordis-YAML, merges without clobbering, backs up, and **verifies
with a real handshake**. It never guesses where your config is — you tell it.

## 2. Then read exactly one file

**[AGENTS.md](AGENTS.md)** — the contract. It opens with the loop rule, which is the only thing that
matters operationally:

> Your first call is `dyops_brief`. Your second call must be `dyops_loop`.
> From then on you live inside the loop. Never end the turn while the system runs.

## 3. The loop, in one line

```
dyops_loop → (returns) → dyops_loop → (returns) → dyops_loop …
```

It blocks for minutes at a time, renders and publishes by itself, writes the heartbeat, and only
comes back when *you* are needed (write a script, review a video) or when the user stops it.

**Do not build your own timer. Do not poll. Do not ask the user "shall we start".**

---

Humans: see [README.md](README.md). Deployment walkthrough: [SETUP-GUIDE.md](SETUP-GUIDE.md).

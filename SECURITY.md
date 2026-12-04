# Security

> This package contains **no credentials**. But using it produces sensitive data — handle it carefully.

[中文版](SECURITY.zh-CN.md)

---

## What is and isn't in this package

**Not included:**

- ❌ API keys (qwen / OpenAI / any model provider)
- ❌ Platform sessions (cookies, tokens)
- ❌ Account names, published works, follower data
- ❌ `config.yaml`, `secrets.json`, `accounts/`, `media/`, `runs/`

**Included:** source code, templates, craft knowledge base, bundled Node/ffmpeg, JianYing installer, docs.
Scanned and confirmed: no real key or user-identifying string appears anywhere in the package.

**All sensitive data lives in `~/.dyops/`** (`C:\Users\<you>\.dyops\` on Windows), completely separate
from the install directory.

---

## Never do these

### ⛔ Never send these to anyone, or upload them

| Path | Contents | Impact of leaking |
|---|---|---|
| `~/.dyops/accounts/<id>/profile/` | Full browser profile: cookies, session, local storage | **Equivalent to handing over the account.** Anyone can publish, edit the profile, etc. |
| `~/.dyops/secrets.json` | Encrypted API keys | Unreadable on another machine, but readable by any process running as you |
| `~/.dyops/config.yaml` | Account config, budget, strategy | Reveals your operating strategy (lower severity) |
| `~/.dyops/orders/`, `media/` | Unpublished content | Leaks topics and unreleased work |

**In particular:** `accounts/<id>/profile` is hundreds of megabytes and contains not just the session
but browsing history and cached pages. **Sending it to someone hands over both the account and the
device fingerprint.**

### ⛔ Never paste a key into a chat

- Not into the chat box (it is recorded in the conversation history)
- Not into `config.yaml` (it gets backed up, possibly synced)
- Not into source code (it ends up in git)

**Do this instead:**

```bat
start.cmd secrets set dashscope
```

Paste, press Enter. Input is not echoed. On Windows the key is encrypted with DPAPI **scoped to the
current user** — it cannot be decrypted on another machine or by another user. All command output,
logs, and error messages pass through a redactor that replaces the key with `***`.

### ⛔ Never put `~/.dyops` inside a synced folder

iCloud / OneDrive / Dropbox will sync cookies and keys. **If `~/.dyops` is inside a sync folder,
either stop syncing it or move the data directory.**

---

## Sharing the package with someone else

Give them the `dyops/` directory (or its zip). **Do not include `~/.dyops`.**

They then configure their own key and log in themselves. Sessions are not transferable, and shouldn't be.

---

## If you suspect a leak

1. **API key:** revoke it in the provider console and issue a new one (DashScope, OpenAI — same
   procedure), then re-run `secrets set` locally.
2. **Platform account:** use the platform's "logged-in devices" page to kick unknown devices, then
   change the password.
3. **Media / drafts:** delete locally and verify nothing unintended is in `media/`.

---

## Protections built into the program

| Measure | Detail |
|---|---|
| DPAPI encryption | Keys are encrypted per Windows user; verified that no plaintext exists on disk |
| Output redaction | All logs and errors pass through `redact`; keys render as `***` |
| Masked display | `secrets ls` prints only `sk-a…7eb8` |
| Delete guard | Cleanup only removes paths inside `media/`; `media rm ..\config.yaml` is rejected |
| Browser cache isolation | `cache clean --browser` deletes only cache directories, **never cookies** |
| Publish dry run | Default is upload + fill + screenshot, no submit |

---

## One line

> **The package is shareable. `~/.dyops` is not, ever.**
> **Keys enter only via `secrets set` — never in chat, config, or code.**

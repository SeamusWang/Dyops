# CLAUDE.md

Read **[AGENTS.md](AGENTS.md)** and follow it exactly. It is the contract for this project.

Short version, in case you only read one paragraph:

1. Your first tool call is `dyops_brief`; your **second must be `dyops_loop`**.
2. You then live inside `dyops_loop`. It returns → call it again. Do not summarise, do not ask the
   user what to do next, do not end the turn while the system is running.
3. The heartbeat is written by the tool and the daemon — never implement your own timer or poll.
4. "继续" means *go back into the loop*. It does not mean `start`, `serve`, or opening the dashboard.
5. Install: `start.cmd skill where` → `start.cmd skill install --auto`. See [START-HERE.md](START-HERE.md).

---
name: status
description: Show MemorySync plugin status — API key, connectivity, identity, project scope and prompts waiting to be retried. Use when the user runs /memorysync:status or asks whether MemorySync is configured and connected.
disable-model-invocation: false
---

# MemorySync status

Run the bundled diagnostic and show the user its output verbatim, then briefly explain anything that needs fixing:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs"
```

Run it with your shell tool. `CLAUDE_PLUGIN_ROOT` is filled in by Claude Code. In other agents, or when it is empty in your shell, start from this skill file: the script is at `../../scripts/status.mjs`, two folders up.

What the fields mean:

- **API key: NOT SET** — automatic saving and recall are off. The user creates a key at https://app.memorysync.io. In Claude Code they run `/plugin configure memorysync@memorysync` and enter it there. In every other agent they set the environment variable: `export MEMORYSYNC_API_KEY=ms_...` in the shell profile, or `setx MEMORYSYNC_API_KEY ms_...` on Windows. Then they start a new session.
- **API key (the plugin's settings)** — the key was entered in Claude Code's plugin settings. A command you run can't use it, so look at "Last session start" to see whether it works.
- **User scope** — whose memory it is. "This computer's user name" means that nobody has set a user ID. To have one memory in every tool, the user sets it to their MemorySync sign-in e-mail: with `/plugin configure` in Claude Code, or as `MEMORYSYNC_USER_ID` in the environment. Whoever already has memories under the computer's name keeps that name.
- **Tenant namespace: default** — an evaluation key; memory works, with evaluation limits.
- **API reachability: FAILED** — the hooks skip until the network or the service is back. The session itself is unaffected.
- **Last session start** — when a session last started here, with which plugin version, and whether memory answered.
- **Project scope** — the project that facts captured from this repo's prompts are tagged with, and that session-start recall asks about. Override with `MEMORYSYNC_PROJECT` for monorepos.
- **Retry spool** — prompts that could not be sent when typed (network down, server error, rate limit). They are delivered automatically by the next stop, compaction or session-end hook once the API is reachable, and dropped after seven days.

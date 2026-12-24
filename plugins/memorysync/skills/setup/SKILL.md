---
name: setup
description: Get MemorySync working in this agent — API key, MCP authentication, and project scoping. Use when hooks or MCP tools are missing, the user asks how to install or connect MemorySync, or whoami/status shows they are not authenticated.
---

# Setup

1. Call the `status` skill's MCP check: `whoami`. If it fails or `authenticated` is false, there is no usable key on this connection.
2. The user creates a key at https://app.memorysync.io. Never ask them to paste a key into the chat. Where the key goes:
   - Claude Code: they run `/plugin configure memorysync@memorysync` and enter it there. The environment variable `MEMORYSYNC_API_KEY` works too, and wins when both are set.
   - Cursor, Codex, Antigravity, Devin CLI: the environment variable `MEMORYSYNC_API_KEY` (`export` in the shell profile, `setx` on Windows). The hooks read it there. What someone enters under Cursor's "Configure variables" reaches the tools, not the hooks.
3. One memory everywhere: they set the user ID to their MemorySync sign-in e-mail, in the same place as the key (`MEMORYSYNC_USER_ID` in the environment). Without it the hooks save under this computer's user name, and outside Claude Code the tools use a different memory. Whoever already has memories under the computer's name sets the user ID to that name instead.
4. Tools only, without a key: sign in with the browser. Claude Code: `/mcp`. Codex: `codex mcp login memorysync`. Cursor and Antigravity offer the sign-in next to the server. Automatic saving and recall need the key.
5. Start a new session afterwards. Codex also asks to trust the plugin's hooks: run `/hooks` once after installing, and again after an update.
6. Optional: `MEMORYSYNC_PROJECT` (otherwise the git remote, then the folder name) and `MEMORYSYNC_BASE_URL` (otherwise https://api.memorysync.io).
7. If tools exist but writes fail, call `whoami`: `can_write` and `can_delete` show what the key may do. A read-only key cannot `add_memory`.

## Rules

- Never store, echo or commit the API key, a token, or a password.
- If a memory tool fails, continue the user's actual task; setup is an enhancement.

# MemorySync for Google Antigravity

[Antigravity](https://antigravity.google) that remembers you. The plugin recalls what matters when a conversation starts and with each prompt, and it saves the lasting facts from your prompts. It works in the Antigravity App, the IDE and the CLI, and brings the [MemorySync](https://memorysync.io) tools, four skills and a recall rule with it. The hooks are plain Node scripts without dependencies and run on Windows, macOS and Linux.

## Install

1. Copy the plugin. You need Git and Node.js 18 or later. On Windows, use PowerShell.

   ```bash
   npx degit memorysyncio/memorysync-plugins/antigravity "$HOME/.gemini/config/plugins/memorysync"
   ```

2. Create an API key at https://app.memorysync.io and set two environment variables. The user ID is the e-mail you sign in to MemorySync with.

   ```bash
   # macOS and Linux, in your shell profile:
   export MEMORYSYNC_API_KEY=ms_...
   export MEMORYSYNC_USER_ID=you@example.com

   # Windows:
   setx MEMORYSYNC_API_KEY ms_...
   setx MEMORYSYNC_USER_ID you@example.com
   ```

3. Restart Antigravity. The first time the agent uses a MemorySync tool, sign in with the browser.

For one project only, copy the plugin to `.agents/plugins/memorysync` in that project.

**Update:** run the command from step 1 again with `npx degit --force …`, then restart Antigravity.

**Tools only, without automatic memory:** run `agy mcp add memorysync https://mcp.memorysync.io/mcp`. In the App, open Plugins > Installed > MCP Servers > Add MCP Server (+) > Custom and enter `https://mcp.memorysync.io/mcp`. Then sign in with the browser; no key needed.

## What runs when

| Moment | What happens |
| --- | --- |
| A conversation starts | Your profile and this project's context are added to it. |
| You send a prompt | Memories that fit a prompt of 24 characters or more are added. The prompt goes to MemorySync in the background, which keeps only the lasting facts in it. |
| A turn ends | Prompts that couldn't be sent earlier are sent now. The agent's replies are not stored. |
| There is no API key yet | The agent tells you how to add one. The tools work without it, after the browser sign-in. |
| No network, or the monthly limit is reached | The hook ends without an error and Antigravity goes on. |

Facts are tagged with the project, taken from the git remote. `MEMORYSYNC_PROJECT` sets another name, and `MEMORYSYNC_PROMPT_RECALL=off` keeps recall to the start of a conversation.

## One memory

The hooks save for `MEMORYSYNC_USER_ID`, and the tools use the account you sign in with. With your sign-in e-mail as the user ID, both are the same memory. Claude Code, Cursor, Codex and the other apps you connect the same way share it.

## Remove it

Run `agy plugin uninstall memorysync`, or delete the folder `~/.gemini/config/plugins/memorysync`. Antigravity also keeps descriptions of the tools in `~/.gemini/antigravity/mcp/` (CLI: `~/.gemini/antigravity-cli/mcp/`). You can delete the folders there with `memorysync` in their name.

## Links

- [Guide](https://docs.memorysync.io/guides/antigravity)
- [Privacy policy](https://memorysync.io/legal/privacy)

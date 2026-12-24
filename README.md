<p align="center">
  <a href="https://memorysync.io">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/memorysyncio/.github/main/assets/logo-mark-white.png">
      <img src="https://raw.githubusercontent.com/memorysyncio/.github/main/assets/logo-mark-black.png" alt="MemorySync" height="44">
    </picture>
  </a>
</p>

<h1 align="center">MemorySync for coding agents</h1>

<p align="center"><b>Long-term memory for Claude Code, Cursor, Codex, Devin and Antigravity.</b></p>

<p align="center">
  <a href="plugins/memorysync/.claude-plugin/plugin.json"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fmemorysyncio%2Fmemorysync-plugins%2Fmain%2Fplugins%2Fmemorysync%2F.claude-plugin%2Fplugin.json&query=%24.version&label=plugin&color=black" alt="Plugin version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/memorysyncio/memorysync-plugins?color=black" alt="License"></a>
</p>

<p align="center">
  <a href="https://docs.memorysync.io/guides/claude-code">Documentation</a> ·
  <a href="https://memorysync.io">Website</a> ·
  <a href="https://x.com/memorysyncio">X</a>
</p>

Your coding agent forgets everything when a session ends. These plugins fix that. Hooks send each prompt to MemorySync, keep the durable facts in it (preferences, decisions, conventions) and put the relevant ones back in context, scoped to the repository you are in.

MemorySync's memory engine runs as a managed service. This repository holds the open-source plugins that connect your agents to it.

## Install

Get an API key at [app.memorysync.io](https://app.memorysync.io). Then, in Claude Code:

```
/plugin marketplace add memorysyncio/memorysync-plugins
/plugin install memorysync@memorysync
/plugin configure memorysync@memorysync
```

The last command asks for your API key. Start a new session and run `/memorysync:status`. The hooks need Node.js 18 or newer on your `PATH`.

## Try it

1. Tell Claude something durable: `We use pnpm in this repo, never npm.`
2. Wait a few seconds (extraction runs in the background), then start a new session with `/clear`.
3. Ask: `Which package manager should I use here?`

Claude answers pnpm. The hooks recalled the fact for this project and put it in context before Claude replied.

## Features

- **Automatic capture.** Each prompt goes to fact extraction the moment you send it, and only the durable facts are stored. Assistant replies are never sent.
- **Recall in context.** Relevant memories are injected at session start and with each prompt of 24 characters or more. Claude Code and Codex re-inject them after context compaction. On Cursor, recall runs at session start and through an always-on rule. Nothing is written to `CLAUDE.md` or `MEMORY.md`.
- **One memory everywhere.** The hooks and the memory tools use the same user ID. Make it your MemorySync sign-in e-mail, and Claude Code, Cursor, Codex and your other apps share one memory.
- **Scoped per project.** Facts are tagged with the git repository you are in, worktrees included. Your preferences follow you across projects and agents.
- **Past fixes on failure.** When a shell command fails in Claude Code or Cursor, notes about that error from earlier sessions show up next to it.
- **Never breaks a session.** The hooks are dependency-free Node scripts for Windows, macOS and Linux, and they exit 0 on every failure. No network or no quota means a turn without memory, not a broken turn. If the key is missing, the session start tells you how to add it.
- **MCP tools and 20 skills.** The MemorySync MCP server and the docs MCP server come bundled, with skills such as `/memorysync:recall`, `/memorysync:remember` and `/memorysync:status`.

## Other agents

Cursor, Codex, the Devin CLI and Antigravity read the key from your environment. The user ID is the e-mail you sign in to MemorySync with.

```bash
# macOS and Linux, in your shell profile
export MEMORYSYNC_API_KEY=ms_...
export MEMORYSYNC_USER_ID=you@example.com

# Windows (new terminals pick it up)
setx MEMORYSYNC_API_KEY ms_...
setx MEMORYSYNC_USER_ID you@example.com
```

### Cursor (Grok Build)

```bash
npx degit memorysyncio/memorysync-plugins/plugins/memorysync "$HOME/.cursor/plugins/local/memorysync"
```

Quit Cursor and open it again. You need Git, and on Windows run the command in PowerShell. On Cursor Teams or Enterprise you can import this repository as a team marketplace instead. [Cursor guide](https://docs.memorysync.io/guides/cursor)

### OpenAI Codex

```bash
codex plugin marketplace add memorysyncio/memorysync-plugins
codex plugin add memorysync@memorysync
```

Run `/hooks` inside Codex and approve the `memorysync` entries, and again after an update. [Codex guide](https://docs.memorysync.io/guides/codex)

### Devin CLI

Copy [`examples/devin/hooks.v1.json`](examples/devin/hooks.v1.json) to `~/.config/devin/hooks.v1.json` and replace `<PLUGIN_SCRIPTS>` with the path to `plugins/memorysync/scripts` in a checkout of this repository. For Devin Desktop, copy [`examples/devin/rules/memorysync.md`](examples/devin/rules/memorysync.md) to `.devin/rules/` and add the MCP server with `npx memorysync-mcp-install --client devin-desktop`. [Devin guide](https://docs.memorysync.io/guides/devin)

### Google Antigravity

```bash
npx degit memorysyncio/memorysync-plugins/antigravity "$HOME/.gemini/config/plugins/memorysync"
```

Restart Antigravity, and sign in with the browser when the agent first uses a MemorySync tool. See [`antigravity/README.md`](antigravity/README.md) for the tools-only setup. [Antigravity guide](https://docs.memorysync.io/guides/antigravity)

### Claude and Claude Cowork

Open [claude.ai/customize/plugins](https://claude.ai/customize/plugins), select **Add > Add marketplace** and enter `memorysyncio/memorysync-plugins`. Then open **MemorySync**, select **Add** and connect **memorysync** under **Connectors**. You sign in with the browser, so you need no API key.

### Claude Code on the web

Commit [`examples/cowork-settings.json`](examples/cowork-settings.json) to your repository as `.claude/settings.json`, then add `MEMORYSYNC_API_KEY` and `MEMORYSYNC_USER_ID` to the session's Cloud Environment variables. Cloud sessions install the plugins that a repository declares.

### OpenCode, OpenClaw and Hermes Agent

These install from npm: `opencode-memorysync` ([guide](https://docs.memorysync.io/guides/opencode)), `openclaw-memorysync` ([guide](https://docs.memorysync.io/guides/openclaw)) and `memorysync-hermes` ([guide](https://docs.memorysync.io/guides/hermes-agent)).

## Configuration

In Claude Code, `/plugin configure memorysync@memorysync` sets the API key and the user ID. For all other settings, and in the other agents, use environment variables. They win over the plugin's own settings.

| Variable | Default | Description |
| --- | --- | --- |
| `MEMORYSYNC_API_KEY` | none | Automatic saving and recall need it. Without it you can still sign in with the browser and use the tools. |
| `MEMORYSYNC_USER_ID` | OS username | Whose memory it is. Your MemorySync sign-in e-mail gives you one memory on every computer and in every app. In Cursor and Codex the tools use the API key's owner until you set it. |
| `MEMORYSYNC_PROJECT` | git remote, else folder name | Overrides the project scope. |
| `MEMORYSYNC_PROMPT_RECALL` | `on` | `off` stops per-prompt recall. Session-start recall stays on. |
| `MEMORYSYNC_FAILURE_RECALL` | `on` | `off` stops the lookup on failed shell commands. |
| `MEMORYSYNC_BASE_URL` | `https://api.memorysync.io` | API base URL. |
| `MEMORYSYNC_CACHE_DIR` | OS temp directory | Where the hooks keep a small cache and the retry spool. |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | unset | When set, the hooks make no network calls. |

## What's in this repository

| Path | Contents |
| --- | --- |
| [`plugins/memorysync/`](plugins/memorysync) | The `memorysync` plugin: hooks, skills, MCP config and a Cursor rule, with manifests for Claude Code, Cursor and Codex. Its README covers every hook, platform by platform. |
| [`building-with-memorysync/`](building-with-memorysync) | A plugin for building apps on the MemorySync API: the builder skill (canonical copy in [`skills/`](skills)) plus the docs MCP server. Install it with `/plugin install building-with-memorysync@memorysync`. |
| [`antigravity/`](antigravity) | A self-contained plugin bundle for Google Antigravity. |
| [`examples/`](examples) | Devin CLI hooks and rule, and the Claude Cowork settings file. |

## Development

The hook scripts use only Node built-ins, so there is nothing to install. The tests run against a local mock of the API.

```bash
node --test tests/hooks.test.mjs tests/platform-hooks.test.mjs tests/manifests.test.mjs
claude plugin validate plugins/memorysync --strict
```

## Documentation and support

- Docs: [Claude Code guide](https://docs.memorysync.io/guides/claude-code), [MCP server overview](https://docs.memorysync.io/mcp/overview), [MCP tool reference](https://docs.memorysync.io/mcp/tools)
- Bugs and requests: [GitHub issues](https://github.com/memorysyncio/memorysync-plugins/issues)
- Email: [rafay@memorysync.io](mailto:rafay@memorysync.io)

## Contributing

Issues and pull requests are welcome. See the [contributing guide](https://github.com/memorysyncio/.github/blob/main/CONTRIBUTING.md).

## License

[MIT](LICENSE)

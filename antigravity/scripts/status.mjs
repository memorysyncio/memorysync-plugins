#!/usr/bin/env node
/**
 * Diagnostic for /memorysync:status — prints a plain-text report of
 * everything a user needs to debug the plugin: key presence, API
 * reachability, tenant namespace, resolved identity and project scope,
 * and prompts waiting in the retry spool.
 *
 * The agent runs it as a command, and a command does not receive what was
 * entered in the plugin's own settings. What the environment does not
 * tell therefore comes from what the last session start kept
 * (lib.readState). Never exits nonzero (it is run inside a session).
 */

import {
  baseUrl,
  configureCommand,
  main,
  networkDisabled,
  pendingSpoolCount,
  readState,
  resolveKey,
  resolveProject,
  resolveTenantId,
  resolveUser,
  sessionKey,
  spoolDir,
} from './lib.mjs'

/** The session start this report is about: this host's, else the latest. */
function lastSession(sessions) {
  if (process.env.CLAUDECODE && sessions.claude) return sessions.claude
  return Object.values(sessions).sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))[0] || null
}

const USER_NOTE = {
  env: '(from MEMORYSYNC_USER_ID)',
  option: "(from the plugin's settings)",
  computer: "(this computer's user name; change it with MEMORYSYNC_USER_ID or in the plugin's settings)",
}

main(async () => {
  const lines = []
  const { key } = resolveKey()
  const base = baseUrl()
  const cwd = process.cwd()
  const project = resolveProject(cwd)
  const session = lastSession(readState().sessions)
  const fromSettings = !key && session && session.keySource === 'option'
  const resolved = resolveUser()
  const user = resolved.source === 'computer' && session && session.userSource === 'option' ? { userId: session.userId, source: 'option' } : resolved

  lines.push('MemorySync plugin status')
  lines.push('------------------------')
  if (key) lines.push(`API key (MEMORYSYNC_API_KEY): set (${key.slice(0, 8)}…)`)
  else if (fromSettings) lines.push(`API key (the plugin's settings): set (${session.keyStart}…)`)
  else {
    lines.push(
      `API key: NOT SET — memory is off. Create a key at https://app.memorysync.io, then in Claude Code run ${configureCommand()}, or set MEMORYSYNC_API_KEY in your environment. Start a new session afterwards.`,
    )
  }
  lines.push(`API origin: ${base}`)
  lines.push(`Network: ${networkDisabled() ? 'DISABLED via CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC — all memory calls are skipped.' : 'allowed'}`)
  lines.push(`User scope: ${user.userId} ${USER_NOTE[user.source]}`)
  lines.push(`Project scope: ${project} ${process.env.MEMORYSYNC_PROJECT ? '(from MEMORYSYNC_PROJECT)' : '(auto-detected; override with MEMORYSYNC_PROJECT)'}`)
  lines.push(`Conversation key: ${sessionKey(project)}`)
  lines.push(`Per-prompt recall: ${(process.env.MEMORYSYNC_PROMPT_RECALL || '').toLowerCase() === 'off' ? 'off (MEMORYSYNC_PROMPT_RECALL=off)' : 'on'}`)
  lines.push(`Failed-command lookup: ${(process.env.MEMORYSYNC_FAILURE_RECALL || '').toLowerCase() === 'off' ? 'off (MEMORYSYNC_FAILURE_RECALL=off)' : 'on'}`)

  if (key) {
    const pending = pendingSpoolCount({ key, base })
    lines.push(
      `Retry spool: ${pending ? `${pending} prompt(s) waiting to be sent (${spoolDir({ key, base })}) — delivered by the next stop, compaction or session-end hook once the API is reachable.` : 'empty'}`,
    )
  }

  if (key && !networkDisabled()) {
    try {
      const started = Date.now()
      const tenant = await resolveTenantId({ key, base })
      lines.push(`API reachability: OK in ${Date.now() - started}ms (tenant namespace: ${tenant}${tenant === 'default' ? ' — evaluation-key fallback' : ''})`)
    } catch (error) {
      lines.push(`API reachability: FAILED (${error && error.message ? error.message : 'unknown error'}) — hooks skip until this recovers.`)
    }
  }

  if (session) {
    const minutes = Math.max(0, Math.round((Date.now() - (Number(session.at) || 0)) / 60000))
    lines.push(`Last session start: ${minutes} min ago, plugin ${session.version}, ${session.result === 'ok' ? 'memory answered' : session.result}`)
  }

  process.stdout.write(lines.join('\n'))
})

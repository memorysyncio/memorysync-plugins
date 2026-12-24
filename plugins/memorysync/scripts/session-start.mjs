#!/usr/bin/env node
/**
 * Session-start hook: recall what MemorySync knows about this user and
 * project and inject it before the first prompt.
 *
 * - Claude Code, Codex, Devin (`SessionStart`; on Claude Code and Codex
 *   also matcher `compact`, for post-compaction re-injection).
 * - Cursor (`sessionStart`): the project comes from `workspace_roots[0]`.
 * - Antigravity (`SessionStart`): the project comes from `cwd` or
 *   `workspacePaths[0]`.
 *
 * lib.respondContext writes the answer in the shape each host reads.
 *
 * The hook also says, rarely and in one line, what the person has to
 * know: that automatic memory is off because there is no API key, or that
 * the tools and automatic saving use different memories
 * (lib.sessionNotice). Claude Code and Codex show that line themselves;
 * on Cursor and Antigravity a hook can only talk to the agent, which
 * passes it on. Without a working key the agent is also told, in every
 * session, to save and recall with the tools itself (lib.MEMORY_OFF).
 *
 * Exit 0 on every path — a memoryless session start is normal; a broken
 * one is never acceptable.
 */

import {
  MEMORY_OFF,
  PLATFORM,
  PLUGIN_VERSION,
  baseUrl,
  eventCwd,
  inSubagent,
  main,
  networkDisabled,
  readState,
  readStdin,
  recallContext,
  renderContext,
  resolveKey,
  resolveProject,
  resolveTenantId,
  resolveUser,
  respondContext,
  sessionNotice,
  usedBefore,
  writeState,
} from './lib.mjs'

async function sessionStart() {
  const event = await readStdin()
  if (networkDisabled() || inSubagent(event)) return {}
  const { key, source: keySource } = resolveKey()
  const user = resolveUser()
  const base = baseUrl()
  const state = readState()
  const project = resolveProject(eventCwd(event))
  const updated = Boolean(key) && state.isNew && usedBefore({ key, base })

  let block = ''
  let result = 'no API key'
  let refused = false
  if (key) {
    try {
      const tenant = await resolveTenantId({ key, base })
      const context = await recallContext({
        key,
        base,
        tenant,
        userId: user.userId,
        prompt: `profile overview: preferences, decisions, facts and context about this user's work on ${project}`,
        k: 8,
        timeoutMs: 6000,
      })
      block = renderContext(context, project)
      result = 'ok'
    } catch (error) {
      refused = Boolean(error) && error.status === 401
      result = refused ? 'the API key was refused (HTTP 401)' : String((error && error.message) || 'no answer').slice(0, 120)
    }
  }

  // Not after a compaction: that is the middle of a session.
  const notice = event.source === 'compact' ? '' : sessionNotice({ state, platform: PLATFORM, keySource, refused, user, updated })
  state.sessions[PLATFORM] = {
    at: Date.now(),
    version: PLUGIN_VERSION,
    keySource,
    keyStart: key ? key.slice(0, 8) : '',
    base,
    userId: user.userId,
    userSource: user.source,
    project,
    result,
  }
  writeState(state)
  return { block: key && !refused ? block : MEMORY_OFF, notice }
}

main(async () => {
  const { block = '', notice = '' } = await sessionStart().catch(() => ({}))
  respondContext({ event: 'SessionStart', context: block, notice })
})

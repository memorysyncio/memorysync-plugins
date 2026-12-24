#!/usr/bin/env node
/**
 * Prompt hook (`UserPromptSubmit`; Antigravity: `PreInvocation`, of
 * which only the call with a new prompt counts, see lib.newPrompt): two
 * jobs, one process.
 *
 * 1. Recall memories relevant to THIS prompt and inject them alongside
 *    it (synchronous — injection requires the hook's stdout — but hard
 *    capped so a slow network can only ever cost a few quiet seconds).
 * 2. Send the user's message to MemorySync for fact extraction — in a
 *    DETACHED child process, so capture adds zero latency to the turn.
 *    Only the durable facts extracted from it are stored; the reply that
 *    follows is not sent. A prompt the network refused waits in the
 *    retry spool for the Stop hook (flush.mjs) to deliver.
 *
 * Recall is skipped for tiny prompts ("yes", "continue") and when
 * MEMORYSYNC_PROMPT_RECALL=off; capture still happens. Exit 0 on every
 * path.
 */

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

import {
  alreadyInjected,
  apiKey,
  baseUrl,
  captureTurn,
  eventCwd,
  main,
  networkDisabled,
  newPrompt,
  readStdin,
  recallContext,
  renderContext,
  resolveProject,
  resolveTenantId,
  resolveUserId,
  respondContext,
} from './lib.mjs'

const MIN_RECALL_PROMPT_CHARS = 24

/** The recalled block for this prompt, or ''. */
async function onPrompt() {
  if (networkDisabled()) return ''
  const key = apiKey()
  if (!key) return ''

  const event = await readStdin()
  const prompt = newPrompt(event)
  if (!prompt) return ''

  const cwd = eventCwd(event)
  const project = resolveProject(cwd)
  const userId = resolveUserId()
  const base = baseUrl()

  // 2. Capture of the user turn. Locally: a DETACHED child, so the turn
  // pays zero latency. In cloud/Cowork sessions ($CLAUDE_CODE_REMOTE):
  // inline with a short cap — a sandbox may reap detached children when
  // the hook exits, and a quietly lost turn is worse than ~1s of latency.
  const payload = { role: 'human', text: prompt, cwd, project, claudeSessionId: event.session_id || event.conversationId || null }
  let persistInline = Boolean(process.env.CLAUDE_CODE_REMOTE)
  if (!persistInline) {
    try {
      const persister = join(dirname(fileURLToPath(import.meta.url)), 'persist-turn.mjs')
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
      const child = spawn(process.execPath, [persister, process.argv[2] || ''], {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, MEMORYSYNC_HOOK_PAYLOAD: encoded },
      })
      child.unref()
    } catch {
      persistInline = true // spawn unavailable — fall back to inline
    }
  }

  if (persistInline) {
    await captureTurn({ key, base, userId, text: prompt, project, agentSession: payload.claudeSessionId, timeoutMs: 3000 })
  }

  // 1. Synchronous recall for injection.
  if ((process.env.MEMORYSYNC_PROMPT_RECALL || '').toLowerCase() === 'off') return ''
  if (prompt.length < MIN_RECALL_PROMPT_CHARS) return ''

  const tenant = await resolveTenantId({ key, base })
  const context = await recallContext({ key, base, tenant, userId, prompt, k: 6, timeoutMs: 5000 })
  const block = renderContext(context, project)
  return block && !alreadyInjected(event, block) ? block : ''
}

main(async () => {
  respondContext({ event: 'UserPromptSubmit', context: await onPrompt().catch(() => '') })
})

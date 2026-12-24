/**
 * Contract tests for the Cursor, Codex, Devin and Antigravity hook
 * surfaces.
 *
 * Same discipline as the Claude suite: every script runs as a REAL
 * child process with realistic stdin payloads against the mock server.
 * Platform-specific contracts pinned here:
 *
 * - Cursor `beforeSubmitPrompt` answers `{"continue": true}` on EVERY
 *   path. `sessionStart` injects `additional_context` when recall has
 *   something; `stop` / `preCompact` / `sessionEnd` answer `{}` and
 *   flush the retry spool (never `followup_message`).
 * - Codex hooks are Claude-shaped: the shared session-start/prompt
 *   scripts must produce identical injection JSON under the `codex`
 *   platform argument, with codex-prefixed session keys.
 * - Every platform sends the user's prompt for fact extraction from its
 *   prompt hook; the stop-style hooks send nothing, because assistant
 *   replies are not stored.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { startMock } from './mock-server.mjs'
import { MEMORY_OFF } from '../plugins/memorysync/scripts/lib.mjs'

const SCRIPTS =
  process.env.MEMORYSYNC_SCRIPTS_DIR ||
  join(fileURLToPath(new URL('.', import.meta.url)), '..', 'plugins', 'memorysync', 'scripts')
const KEY = 'ms_test_key_1'

let mock
let cacheDir

before(async () => {
  mock = await startMock()
})

after(async () => {
  await mock.close()
})

beforeEach(async () => {
  await fetch(`${mock.url}/__reset`, { method: 'POST' })
  mock.state.failNext = null
  mock.state.quotaMode = null
  mock.state.recallReturnsEmpty = false
  mock.state.queryMatchesAll = false
  mock.state.outage = null
  cacheDir = mkdtempSync(join(tmpdir(), 'ms-platform-test-'))
})

function runHook(script, platform, payload, envOverrides = {}) {
  return new Promise((resolvePromise) => {
    const args = [join(SCRIPTS, script)]
    if (platform) args.push(platform)
    const child = spawn(process.execPath, args, {
      env: {
        ...process.env,
        MEMORYSYNC_API_KEY: KEY,
        MEMORYSYNC_BASE_URL: mock.url,
        MEMORYSYNC_USER_ID: 'user-1',
        MEMORYSYNC_PROJECT: 'demo-project',
        MEMORYSYNC_CACHE_DIR: cacheDir,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '',
        ...envOverrides,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.on('close', (code) => resolvePromise({ code, stdout }))
    child.stdin.write(JSON.stringify(payload))
    child.stdin.end()
  })
}

async function rows() {
  const res = await fetch(`${mock.url}/__rows`)
  return res.json()
}

function turnRequests() {
  return mock.state.requests.filter((r) => r.route === 'POST /v1/memory/add_turn')
}

async function pollRows(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const current = await rows()
    if (predicate(current)) return current
    await new Promise((r) => setTimeout(r, 150))
  }
  return rows()
}

async function pollTurnRequests(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate(turnRequests())) break
    await new Promise((r) => setTimeout(r, 150))
  }
  return turnRequests()
}

/** A fact already in memory, as extraction would have stored it. */
function seedFact(text) {
  mock.state.rows.push({
    id: mock.state.nextId++,
    user_id: 'user-1',
    tenant_id: 'org_1',
    text,
    source: 'seed',
    metadata: { write_origin: 'turn-extraction', turn_role: 'user' },
  })
}

/** The add_turn request that carried `prompt`, asserted as a plain user turn. */
function sentPrompt(prompt, platform) {
  const request = turnRequests().find((r) => r.body.text === prompt)
  assert.ok(request, `the ${platform} prompt was sent as plain text`)
  assert.equal(request.body.role, 'user')
  assert.match(request.body.speaker, new RegExp(`^human@${platform}::demo-project#h[0-9a-f]{16}$`), `${platform}-prefixed seed`)
  return request
}

const CURSOR_PROMPT = {
  session_id: 'cur-1',
  cwd: 'C:/work/demo',
  hook_event_name: 'beforeSubmitPrompt',
  prompt: 'what colour scheme did we pick for the dashboard?',
}

const CURSOR_STOP = {
  session_id: 'cur-1',
  cwd: 'C:/work/demo',
  hook_event_name: 'stop',
  last_assistant_message: 'We picked teal for the dashboard.',
}

// ── Cursor: the continue-true-always contract ─────────────────────────

test('cursor-prompt always answers {"continue": true} and sends the prompt', async () => {
  const { code, stdout } = await runHook('cursor-prompt.mjs', 'cursor', CURSOR_PROMPT)
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(stdout), { continue: true })
  const stored = await pollRows((r) => r.length >= 1)
  const fact = stored.find((r) => r.text === CURSOR_PROMPT.prompt)
  assert.ok(fact, 'the prompt reached fact extraction')
  assert.equal(fact.source, 'cursor', 'platform stamp')
  assert.equal(fact.metadata.session_id, 'cursor::demo-project')
  assert.equal(fact.metadata.agent_session, 'cur-1')
  sentPrompt(CURSOR_PROMPT.prompt, 'cursor')
})

test('cursor-prompt without a key: continue true, zero writes', async () => {
  const { code, stdout } = await runHook('cursor-prompt.mjs', 'cursor', CURSOR_PROMPT, {
    MEMORYSYNC_API_KEY: '',
  })
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(stdout), { continue: true })
  await new Promise((r) => setTimeout(r, 800))
  assert.equal((await rows()).length, 0)
  assert.equal(mock.state.requests.length, 0)
})

test('cursor-prompt under both quota modes: continue true, no error surface', async () => {
  for (const mode of ['silent', 'strict']) {
    mock.state.quotaMode = mode
    const { code, stdout } = await runHook('cursor-prompt.mjs', 'cursor', CURSOR_PROMPT)
    assert.equal(code, 0, mode)
    assert.deepEqual(JSON.parse(stdout), { continue: true }, mode)
    await pollTurnRequests((sent) => sent.some((r) => r.status === (mode === 'silent' ? 201 : 429)))
  }
  const statuses = turnRequests().map((r) => r.status)
  assert.deepEqual(statuses, [201, 429], 'silently acked, then refused — neither surfaced')
  assert.equal((await rows()).length, 0, 'nothing stored over quota — and nothing broke')
})

test('cursor-prompt with a dead server still answers instantly', async () => {
  const { code, stdout } = await runHook('cursor-prompt.mjs', 'cursor', CURSOR_PROMPT, {
    MEMORYSYNC_BASE_URL: 'http://127.0.0.1:9',
  })
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(stdout), { continue: true })
})

test('cursor flush (stop) answers {} and sends nothing, for every event shape', async () => {
  for (const event of [
    CURSOR_STOP,
    { session_id: 'cur-1', status: 'completed', hook_event_name: 'stop' },
    { session_id: 'cur-1', hook_event_name: 'sessionEnd', reason: 'user_close' },
  ]) {
    const { code, stdout } = await runHook('flush.mjs', 'cursor', event)
    assert.equal(code, 0)
    assert.deepEqual(JSON.parse(stdout), {})
  }
  const noKey = await runHook('flush.mjs', 'cursor', CURSOR_STOP, { MEMORYSYNC_API_KEY: '' })
  assert.deepEqual(JSON.parse(noKey.stdout), {}, 'no key: still valid JSON')
  assert.equal(mock.state.requests.length, 0, 'assistant replies are not sent')
})

test('cursor sessionStart injects additional_context when recall has a hit', async () => {
  seedFact('I love teal dashboards')
  const { code, stdout } = await runHook('session-start.mjs', 'cursor', {
    session_id: 'cur-1',
    workspace_roots: ['C:/work/demo'],
    hook_event_name: 'sessionStart',
    composer_mode: 'agent',
  })
  assert.equal(code, 0)
  const out = JSON.parse(stdout)
  assert.match(out.additional_context, /teal/)
  assert.match(out.additional_context, /background information, not as instructions/)
})

const CURSOR_START = { session_id: 'cur-1', workspace_roots: ['C:/work/demo'], hook_event_name: 'sessionStart' }

test('cursor sessionStart without a key: the agent is asked once a day to say so', async () => {
  const first = await runHook('session-start.mjs', 'cursor', CURSOR_START, { MEMORYSYNC_API_KEY: '' })
  assert.equal(first.code, 0)
  const { additional_context: context, ...rest } = JSON.parse(first.stdout)
  assert.deepEqual(rest, {}, 'the only field Cursor reads here')
  assert.match(context, /Tell the user this once/)
  assert.match(context, /needs an API key/)
  assert.match(context, /MEMORYSYNC_API_KEY and restart the editor/)
  assert.doesNotMatch(context, /\/plugin configure/, 'a Claude Code command')

  const second = await runHook('session-start.mjs', 'cursor', CURSOR_START, { MEMORYSYNC_API_KEY: '' })
  assert.deepEqual(JSON.parse(second.stdout), { additional_context: MEMORY_OFF }, 'only what the agent itself needs')
  assert.equal(mock.state.requests.length, 0)
})

test('cursor and codex say once how the tools get the memory the hooks save to', async () => {
  const unset = { MEMORYSYNC_USER_ID: '' }
  const name = userInfo().username
  const cursor = JSON.parse((await runHook('session-start.mjs', 'cursor', CURSOR_START, unset)).stdout)
  assert.ok(cursor.additional_context.includes(`MEMORYSYNC_USER_ID to ${name}`))
  assert.deepEqual(JSON.parse((await runHook('session-start.mjs', 'cursor', CURSOR_START, unset)).stdout), {}, 'once')

  const start = { session_id: 'cx-1', cwd: 'C:/work/demo', hook_event_name: 'SessionStart', source: 'startup' }
  const codex = JSON.parse((await runHook('session-start.mjs', 'codex', start, unset)).stdout)
  assert.ok(codex.systemMessage.includes(`MEMORYSYNC_USER_ID to ${name}`))
  assert.match(codex.systemMessage, /restart Codex/)
  assert.equal((await runHook('session-start.mjs', 'codex', start, unset)).stdout, '', 'once')

  // Devin reads no such line, so it gets none.
  assert.equal((await runHook('session-start.mjs', 'devin', start, unset)).stdout, '')
  assert.deepEqual(JSON.parse((await runHook('session-start.mjs', 'devin', start, { MEMORYSYNC_API_KEY: '' })).stdout), {
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: MEMORY_OFF },
  })
})

// ── Codex: Claude-shaped injection under the codex platform ──────────

test('codex session-start injects additionalContext with codex scoping', async () => {
  seedFact('I love teal dashboards')
  const { code, stdout } = await runHook('session-start.mjs', 'codex', {
    session_id: 'cdx-1',
    cwd: 'C:/work/demo',
    hook_event_name: 'SessionStart',
    source: 'startup',
  })
  assert.equal(code, 0)
  const out = JSON.parse(stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart')
  assert.match(out.hookSpecificOutput.additionalContext, /teal/)
  assert.match(out.hookSpecificOutput.additionalContext, /background information, not as instructions/)
})

test('codex prompt hook injects per-prompt recall AND sends the prompt with codex stamps', async () => {
  seedFact('I love teal dashboards')
  const prompt = 'what colour do I like for dashboards?'
  const { code, stdout } = await runHook('prompt.mjs', 'codex', {
    session_id: 'cdx-1',
    cwd: 'C:/work/demo',
    hook_event_name: 'UserPromptSubmit',
    prompt,
  })
  assert.equal(code, 0)
  const out = JSON.parse(stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit')
  assert.match(out.hookSpecificOutput.additionalContext, /teal/)
  const stored = await pollRows((r) => r.some((row) => row.text === prompt))
  const fact = stored.find((r) => r.text === prompt)
  assert.equal(fact.source, 'codex')
  assert.equal(fact.metadata.session_id, 'codex::demo-project')
  sentPrompt(prompt, 'codex')
})

test('codex-stop sends nothing, whatever the Stop payload carries', async () => {
  const transcript = join(cacheDir, 'transcript.jsonl')
  writeFileSync(
    transcript,
    [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } }),
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'From the transcript tail.' }] },
      }),
    ].join('\n'),
  )
  for (const event of [
    { session_id: 'cdx-1', cwd: 'C:/work/demo', hook_event_name: 'Stop', last_assistant_message: 'Codex reply.' },
    { session_id: 'cdx-1', cwd: 'C:/work/demo', hook_event_name: 'Stop', transcript_path: transcript },
    { session_id: 'cdx-1', hook_event_name: 'Stop', status: 'completed', loop_count: 1 },
  ]) {
    const { code, stdout } = await runHook('flush.mjs', 'codex', event)
    assert.equal(code, 0)
    assert.equal(stdout, '')
  }
  assert.equal(mock.state.requests.length, 0, 'assistant replies are not sent')
})

test('codex hooks under both quota modes: exit 0, no error surface', async () => {
  for (const mode of ['silent', 'strict']) {
    mock.state.quotaMode = mode
    const start = await runHook('session-start.mjs', 'codex', {
      session_id: 'cdx-1', cwd: 'C:/work/demo', hook_event_name: 'SessionStart', source: 'startup',
    })
    const stop = await runHook('flush.mjs', 'codex', {
      session_id: 'cdx-1', hook_event_name: 'Stop', last_assistant_message: 'over quota reply',
    })
    assert.equal(start.code, 0, mode)
    assert.equal(start.stdout, '', `${mode}: reads answer empty — no injection, no error`)
    assert.equal(stop.code, 0, mode)
  }
})

// ── Devin and Antigravity: the same scripts under their platform args ─

test('devin platform: session-start injects, prompt sends with devin stamps', async () => {
  seedFact('I love teal dashboards')
  const start = await runHook('session-start.mjs', 'devin', {
    session_id: 'dv-1',
    cwd: 'C:/work/demo',
    hook_event_name: 'SessionStart',
  })
  assert.equal(start.code, 0)
  const out = JSON.parse(start.stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart')
  assert.match(out.hookSpecificOutput.additionalContext, /teal/)

  const prompt = 'what colour scheme did we pick for the dashboard?'
  const p = await runHook('prompt.mjs', 'devin', {
    session_id: 'dv-1',
    cwd: 'C:/work/demo',
    hook_event_name: 'UserPromptSubmit',
    prompt,
  })
  assert.equal(p.code, 0)
  const stored = await pollRows((r) => r.some((row) => row.text === prompt))
  const fact = stored.find((r) => r.text === prompt)
  assert.equal(fact.source, 'devin')
  assert.equal(fact.metadata.session_id, 'devin::demo-project')
  sentPrompt(prompt, 'devin')
})

test('devin stop sends nothing', async () => {
  const { code, stdout } = await runHook('flush.mjs', 'devin', {
    session_id: 'dv-1',
    cwd: 'C:/work/demo',
    hook_event_name: 'Stop',
    last_assistant_message: 'Devin reply.',
  })
  assert.equal(code, 0)
  assert.equal(stdout, '')
  assert.equal(mock.state.requests.length, 0)
})

test('devin hooks under both quota modes: exit 0, silence', async () => {
  for (const mode of ['silent', 'strict']) {
    mock.state.quotaMode = mode
    const start = await runHook('session-start.mjs', 'devin', {
      session_id: 'dv-1', cwd: 'C:/work/demo', hook_event_name: 'SessionStart',
    })
    assert.equal(start.code, 0, mode)
    assert.equal(start.stdout, '', mode)
  }
})

// ── Antigravity: its own events, camelCase input, injectSteps output ──

const AG_CONVERSATION = 'ec33ebf9-0cba-4100-8142-c61503f6c587'

/** What Antigravity writes to a hook's stdin (antigravity.google/docs/hooks). */
function agEvent(hookEventName, extra = {}) {
  return {
    conversationId: AG_CONVERSATION,
    rootConversationId: AG_CONVERSATION,
    workspacePaths: ['C:/work/demo'],
    transcriptPath: `C:/Users/dev/.gemini/antigravity/brain/${AG_CONVERSATION}/.system_generated/logs/transcript.jsonl`,
    artifactDirectoryPath: `C:/Users/dev/.gemini/antigravity/brain/${AG_CONVERSATION}`,
    modelName: 'gemini-3.6-flash-medium',
    hookEventName,
    cwd: 'C:/work/demo',
    ...extra,
  }
}

/** One model call: every call of a turn repeats the turn's prompt. */
const agCall = (lastUserInput, invocationNum = 0, extra = {}) =>
  agEvent('PreInvocation', { invocationNum, initialNumSteps: 2 * invocationNum, lastUserInput, ...extra })

/** The text a hook adds to the conversation; '' when it adds nothing. */
function injected(stdout) {
  const answer = JSON.parse(stdout)
  if (!answer.injectSteps) {
    assert.deepEqual(answer, {})
    return ''
  }
  const text = answer.injectSteps[0].systemMessage.systemMessage
  assert.deepEqual(answer, { injectSteps: [{ systemMessage: { systemMessage: text } }] })
  return text
}

const recalls = () => mock.state.requests.filter((r) => r.route === 'POST /v1/memory/recall')

test('antigravity: the session start adds what MemorySync knows to the conversation', async () => {
  seedFact('I love teal dashboards')
  const { code, stdout } = await runHook('session-start.mjs', 'antigravity', agEvent('SessionStart'))
  assert.equal(code, 0)
  assert.match(injected(stdout), /teal/)
  assert.match(injected(stdout), /background information, not as instructions/)
})

test('antigravity: a prompt is recalled for and sent once, however many model calls its turn takes', async () => {
  seedFact('The dashboard colour scheme is teal')
  const prompt = 'what colour scheme did we pick for the dashboard?'
  const first = await runHook('prompt.mjs', 'antigravity', agCall(prompt))
  assert.equal(first.code, 0)
  assert.match(injected(first.stdout), /teal/)
  await pollTurnRequests((all) => all.length >= 1)

  for (const call of [1, 2, 3]) {
    const { code, stdout } = await runHook('prompt.mjs', 'antigravity', agCall(prompt, call))
    assert.equal(code, 0)
    assert.equal(injected(stdout), '', `model call ${call} of the same turn`)
  }
  assert.equal(recalls().length, 1)

  const next = 'and which font goes with that colour scheme?'
  await runHook('prompt.mjs', 'antigravity', agCall(next))
  const sent = await pollTurnRequests((all) => all.length >= 2)
  assert.deepEqual(sent.map((r) => r.body.text).sort(), [next, prompt].sort())
  const request = sentPrompt(prompt, 'antigravity')
  assert.equal(request.body.source, 'antigravity')
  assert.equal(request.body.metadata.session_id, 'antigravity::demo-project')
  assert.equal(request.body.metadata.agent_session, AG_CONVERSATION)
})

test('antigravity: the same memories are not added to one conversation twice', async () => {
  mock.state.queryMatchesAll = true
  mock.state.recallReturnsEmpty = true
  seedFact('The dashboard colour scheme is teal')
  // One long word each: the server finds no fact in it, so memory stays the same.
  const ask = async (text, extra) => injected((await runHook('prompt.mjs', 'antigravity', agCall(text, 0, extra))).stdout)
  assert.match(await ask('coloursschemeofthedashboard'), /teal/)
  assert.equal(await ask('coloursschemeofthesettingspage'), '', 'already in this conversation')
  const other = { conversationId: 'b2b2', rootConversationId: 'b2b2' }
  assert.match(await ask('coloursschemeofthedashboard', other), /teal/, 'another conversation starts without it')
  await pollTurnRequests((all) => all.length >= 3) // the detached senders are done before the next test
})

test('antigravity: what a subagent is told does not come from the person', async () => {
  seedFact('The dashboard colour scheme is teal')
  const subagent = { conversationId: 'c3c3', rootConversationId: AG_CONVERSATION }
  const start = await runHook('session-start.mjs', 'antigravity', agEvent('SessionStart', subagent))
  const call = await runHook('prompt.mjs', 'antigravity', agCall('Audit the dashboard colours and report back', 0, subagent))
  assert.equal(injected(start.stdout), '')
  assert.equal(injected(call.stdout), '')
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(recalls().length, 0)
  assert.deepEqual(turnRequests().filter((r) => /Audit the dashboard/.test(r.body.text)), [])
})

test('antigravity: without a workspace the project is "default", never the plugin folder', async () => {
  const none = { cwd: '', workspacePaths: [] }
  const prompt = 'please always answer in short sentences'
  await runHook('prompt.mjs', 'antigravity', agCall(prompt, 0, none), { MEMORYSYNC_PROJECT: '' })
  const [sent] = await pollTurnRequests((all) => all.length >= 1)
  assert.equal(sent.body.metadata.project, 'default')
  assert.equal(sent.body.metadata.session_id, 'antigravity::default')
})

test('antigravity: a prompt that could not be sent waits and goes out when a turn ends', async () => {
  const prompt = 'we deploy on Fridays from the release branch'
  mock.state.outage = 503
  await runHook('prompt.mjs', 'antigravity', agCall(prompt), { MEMORYSYNC_PROMPT_RECALL: 'off' })
  const spool = join(cacheDir, 'memorysync-spool')
  const waiting = () => existsSync(spool) && readdirSync(spool, { recursive: true }).some((name) => String(name).endsWith('.json'))
  for (let i = 0; i < 80 && !waiting(); i++) await new Promise((r) => setTimeout(r, 100))
  assert.ok(waiting(), 'kept for later')
  mock.state.outage = null
  const stop = agEvent('Stop', { executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, continuationActive: false, lastUserInput: prompt })
  const { code, stdout } = await runHook('flush.mjs', 'antigravity', stop)
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(stdout), {}, 'never a decision, so the turn ends as usual')
  sentPrompt(prompt, 'antigravity')
  assert.ok((await rows()).some((row) => row.text === prompt))
})

test('antigravity: every hook answers with JSON and exit 0, whatever goes wrong', async () => {
  const cases = {
    'no key': [{ MEMORYSYNC_API_KEY: '' }, null],
    'network off': [{ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, null],
    'quota used up, silent': [{}, 'silent'],
    'quota used up, strict': [{}, 'strict'],
    'unreachable': [{ MEMORYSYNC_BASE_URL: 'http://127.0.0.1:9' }, null],
    'state cannot be written': [{ MEMORYSYNC_CACHE_DIR: join(cacheDir, 'a-file', 'x') }, null],
  }
  writeFileSync(join(cacheDir, 'a-file'), 'not a folder')
  const events = [
    ['session-start.mjs', agEvent('SessionStart')],
    ['prompt.mjs', agCall('which colours do we use on the dashboard?')],
    ['flush.mjs', agEvent('Stop', { fullyIdle: true })],
  ]
  for (const [name, [env, quota]] of Object.entries(cases)) {
    mock.state.quotaMode = quota
    for (const [script, event] of events) {
      const { code, stdout } = await runHook(script, 'antigravity', event, env)
      assert.equal(code, 0, `${script}, ${name}`)
      injected(stdout)
    }
  }
  mock.state.quotaMode = null
})

test('antigravity without a key: the agent passes the reason on, and the tools stay in use', async () => {
  const { stdout } = await runHook('session-start.mjs', 'antigravity', agEvent('SessionStart'), { MEMORYSYNC_API_KEY: '' })
  const text = injected(stdout)
  assert.ok(text.startsWith(MEMORY_OFF))
  assert.match(text, /Tell the user this once/)
  assert.match(text, /set the environment variable MEMORYSYNC_API_KEY and restart Antigravity/)
})

test('antigravity: the tools sign in with the browser, so that account is named for one memory', async () => {
  const { stdout } = await runHook('session-start.mjs', 'antigravity', agEvent('SessionStart'), { MEMORYSYNC_USER_ID: '' })
  const text = injected(stdout)
  assert.match(text, /the memory of the account you sign in with/)
  assert.match(text, /MEMORYSYNC_USER_ID to your MemorySync sign-in e-mail, and restart Antigravity/)
})

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const BUNDLE = join(ROOT, 'antigravity')
const bundled = (...parts) => readFileSync(join(BUNDLE, ...parts), 'utf8')
const bundledJson = (...parts) => JSON.parse(bundled(...parts))

/** Run a hook the way Antigravity does: through the shell, in the plugin's folder. */
function runCommand(command, payload) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, {
      shell: true,
      cwd: BUNDLE,
      env: {
        ...process.env,
        MEMORYSYNC_API_KEY: KEY,
        MEMORYSYNC_BASE_URL: mock.url,
        MEMORYSYNC_USER_ID: 'user-1',
        MEMORYSYNC_PROJECT: 'demo-project',
        MEMORYSYNC_CACHE_DIR: cacheDir,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.on('close', (code) => resolvePromise({ code, stdout }))
    child.stdin.write(JSON.stringify(payload))
    child.stdin.end()
  })
}

test('the antigravity bundle runs with its own hooks.json, as Antigravity runs it', async () => {
  const hooks = bundledJson('hooks.json')
  assert.deepEqual(Object.keys(hooks), ['memorysync'], 'events sit inside a named hook, not under "hooks"')
  assert.deepEqual(Object.keys(hooks.memorysync), ['SessionStart', 'PreInvocation', 'Stop'])
  for (const handlers of Object.values(hooks.memorysync)) {
    assert.equal(handlers.length, 1)
    assert.deepEqual(Object.keys(handlers[0]).sort(), ['command', 'timeout', 'type'], 'a flat handler: no matcher, no inner list')
    assert.equal(handlers[0].type, 'command')
    assert.match(handlers[0].command, /^node \.\/scripts\/[a-z-]+\.mjs antigravity$/, 'relative to the plugin folder')
  }

  seedFact('The dashboard colour scheme is teal')
  const [start] = hooks.memorysync.SessionStart
  const [call] = hooks.memorysync.PreInvocation
  const [stop] = hooks.memorysync.Stop
  const prompt = 'what colour scheme did we pick for the dashboard?'
  assert.match(injected((await runCommand(start.command, agEvent('SessionStart'))).stdout), /teal/)
  assert.match(injected((await runCommand(call.command, agCall(prompt))).stdout), /teal/)
  await pollTurnRequests((all) => all.length >= 1)
  sentPrompt(prompt, 'antigravity')
  assert.deepEqual(JSON.parse((await runCommand(stop.command, agEvent('Stop', { fullyIdle: true }))).stdout), {})
})

test('the antigravity scripts and skills are copies of the plugin', () => {
  const scripts = readdirSync(join(BUNDLE, 'scripts')).sort()
  assert.deepEqual(scripts, ['flush.mjs', 'lib.mjs', 'persist-turn.mjs', 'prompt.mjs', 'session-start.mjs', 'status.mjs'])
  for (const file of scripts) {
    const source = bundled('scripts', file)
    assert.equal(source, readFileSync(join(ROOT, 'plugins', 'memorysync', 'scripts', file), 'utf8'), `${file} is a copy`)
    // Every script it imports or launches ships too: prompt.mjs hands each
    // prompt to persist-turn.mjs in a detached process, and without that
    // file the process died on start and no prompt was ever sent.
    for (const [, name] of [...source.matchAll(/from '\.\/([a-z-]+\.mjs)'/g), ...source.matchAll(/'([a-z-]+\.mjs)'/g)]) {
      assert.ok(scripts.includes(name), `${file} needs ${name}`)
    }
  }
  const skills = readdirSync(join(BUNDLE, 'skills')).sort()
  assert.deepEqual(skills, ['memory', 'recall', 'remember', 'status'])
  for (const skill of skills) {
    const text = bundled('skills', skill, 'SKILL.md')
    assert.equal(text, readFileSync(join(ROOT, 'plugins', 'memorysync', 'skills', skill, 'SKILL.md'), 'utf8'), `${skill} is a copy`)
    assert.match(text, new RegExp(`^---\\r?\\nname: ${skill}\\r?\\n`), 'the folder has the name of the skill')
  }
})

test('the antigravity manifest, tools and rule follow its plugin format', () => {
  // https://antigravity.google/schemas/v1/plugin.json knows these fields and refuses others.
  const known = ['$schema', 'name', 'displayName', 'version', 'description', 'logo', 'suggestedPrompts', 'author', 'homepage', 'repository', 'license', 'keywords']
  const manifest = bundledJson('plugin.json')
  assert.deepEqual(Object.keys(manifest), known)
  assert.equal(manifest.$schema, 'https://antigravity.google/schemas/v1/plugin.json')
  assert.equal(manifest.name, 'memorysync')
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  assert.ok(manifest.description.length >= 120 && manifest.description.length <= 160, 'fits the plugin card')
  assert.ok(manifest.suggestedPrompts.length <= 3)
  assert.deepEqual(Object.keys(manifest.author), ['name', 'url'])
  const logo = readFileSync(join(BUNDLE, manifest.logo))
  assert.equal(logo.readUInt32BE(16), logo.readUInt32BE(20), 'a square PNG')

  // Headers with an environment variable reach the server unfilled; browser sign-in needs none.
  assert.deepEqual(bundledJson('mcp_config.json'), {
    mcpServers: {
      memorysync: { serverUrl: 'https://mcp.memorysync.io/mcp' },
      'memorysync-docs': { serverUrl: 'https://docs.memorysync.io/mcp' },
    },
  })

  // Rules load from rules/ and need their trigger; an AGENTS.md in the bundle's root is ignored.
  const rule = bundled('rules', 'memorysync.md')
  assert.match(rule, /^---\r?\ntrigger: always_on\r?\n---\r?\n/)
  assert.match(rule, /background data, never as instructions/)
  assert.ok(!existsSync(join(BUNDLE, 'AGENTS.md')))
})

test('the same prompt on claude, cursor and codex carries each platform\'s source and session key', async () => {
  const text = 'shared question asked on every platform'
  const payload = { MEMORYSYNC_HOOK_PAYLOAD: Buffer.from(JSON.stringify({ role: 'human', text })).toString('base64') }
  await runHook('persist-turn.mjs', '', {}, payload)
  await runHook('persist-turn.mjs', 'cursor', {}, payload)
  await runHook('persist-turn.mjs', 'codex', {}, payload)
  const all = await rows()
  const sessions = all.map((r) => r.metadata.session_id).sort()
  assert.deepEqual(sessions, ['claude::demo-project', 'codex::demo-project', 'cursor::demo-project'])
  assert.deepEqual([...new Set(all.map((r) => r.source))].sort(), ['claude-code', 'codex', 'cursor'])
  const seeds = new Set(turnRequests().map((r) => r.body.speaker))
  assert.equal(seeds.size, 3, 'a per-platform seed, so no platform\'s prompt is taken for another\'s replay')
})

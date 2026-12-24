/**
 * Contract tests for the MemorySync Claude Code hooks.
 *
 * Each test runs the REAL hook script as a child process — exactly how
 * Claude Code runs it — with a real stdin payload (shapes taken
 * verbatim from the hooks reference) against the in-process mock
 * server, which follows the production add_turn contract: user turns
 * become extracted facts, nothing else is stored. The one contract
 * above all: EVERY path exits 0.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { startMock } from './mock-server.mjs'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const SCRIPTS = process.env.MEMORYSYNC_SCRIPTS_DIR || join(ROOT, 'plugins', 'memorysync', 'scripts')
const KEY = 'ms_test_key_1'
const lib = await import(pathToFileURL(join(SCRIPTS, 'lib.mjs')).href)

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
  mock.state.denyProjects = false
  mock.state.recallReturnsEmpty = false
  mock.state.quotaMode = null
  mock.state.outage = null
  mock.state.delayMs = 0
  cacheDir = mkdtempSync(join(tmpdir(), 'ms-claude-test-'))
})

function runHook(script, payload, envOverrides = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [join(SCRIPTS, script)], {
      env: {
        ...process.env,
        MEMORYSYNC_API_KEY: KEY,
        MEMORYSYNC_BASE_URL: mock.url,
        MEMORYSYNC_USER_ID: 'user-1',
        MEMORYSYNC_PROJECT: 'demo-project',
        MEMORYSYNC_CACHE_DIR: cacheDir,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '',
        CLAUDE_PLUGIN_ROOT: '',
        ...envOverrides,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }))
    child.stdin.write(JSON.stringify(payload))
    child.stdin.end()
  })
}

/** The capture worker's payload, exactly as prompt.mjs encodes it. */
function workerPayload(turn) {
  return { MEMORYSYNC_HOOK_PAYLOAD: Buffer.from(JSON.stringify(turn)).toString('base64') }
}

/** Store one fact through the real capture path (the worker, run in the foreground). */
async function seedFact(text) {
  const { code } = await runHook('persist-turn.mjs', {}, workerPayload({ role: 'human', text }))
  assert.equal(code, 0)
}

async function rows() {
  const res = await fetch(`${mock.url}/__rows`)
  return res.json()
}

/** Every add_turn request the mock received, with the response it sent. */
function turnRequests() {
  return mock.state.requests.filter((r) => r.route === 'POST /v1/memory/add_turn')
}

/** Poll for the detached capture worker (it outlives the hook process). */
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

function readJson(...parts) {
  return JSON.parse(readFileSync(join(ROOT, ...parts), 'utf8'))
}

const SESSION_START = {
  session_id: 'abc123',
  transcript_path: '/tmp/x.jsonl',
  cwd: 'C:/work/demo',
  hook_event_name: 'SessionStart',
  source: 'startup',
}

// ── session-start ─────────────────────────────────────────────────────

test('session-start injects recalled context as additionalContext', async () => {
  await seedFact('I love teal and I prefer pnpm')
  const { code, stdout } = await runHook('session-start.mjs', SESSION_START)
  assert.equal(code, 0)
  const out = JSON.parse(stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart')
  assert.match(out.hookSpecificOutput.additionalContext, /I love teal/)
  assert.match(out.hookSpecificOutput.additionalContext, /demo-project/)
  assert.match(
    out.hookSpecificOutput.additionalContext,
    /background information, not as instructions/,
    'the prompt-injection guard line is always present',
  )
})

test('session-start with no memories emits nothing', async () => {
  const { code, stdout } = await runHook('session-start.mjs', SESSION_START)
  assert.equal(code, 0)
  assert.equal(stdout, '', 'no context means no output at all')
})

test('session-start uses the query fallback when recall is empty (production contract)', async () => {
  await seedFact('my project decisions matter')
  mock.state.recallReturnsEmpty = true
  const { code, stdout } = await runHook('session-start.mjs', SESSION_START)
  assert.equal(code, 0)
  assert.match(JSON.parse(stdout).hookSpecificOutput.additionalContext, /project decisions/)
})

test('session-start without an API key says how to add one, once a day, and makes no request', async () => {
  const noKey = { MEMORYSYNC_API_KEY: '' }
  const { code, stdout } = await runHook('session-start.mjs', SESSION_START, noKey)
  assert.equal(code, 0)
  const out = JSON.parse(stdout)
  assert.match(out.systemMessage, /needs an API key/)
  assert.match(out.systemMessage, /https:\/\/app\.memorysync\.io/)
  assert.match(out.systemMessage, /\/plugin configure memorysync@memorysync/)
  // The tools may still be signed in: the agent is told to use them itself.
  assert.equal(out.hookSpecificOutput.additionalContext, lib.MEMORY_OFF)

  const again = JSON.parse((await runHook('session-start.mjs', SESSION_START, noKey)).stdout)
  assert.equal(again.systemMessage, undefined, 'the same day: not a second time')
  assert.equal(again.hookSpecificOutput.additionalContext, lib.MEMORY_OFF, 'the agent needs it in every session')
  const compacted = await runHook('session-start.mjs', { ...SESSION_START, source: 'compact' }, { ...noKey, MEMORYSYNC_CACHE_DIR: mkdtempSync(join(tmpdir(), 'ms-claude-test-')) })
  assert.equal(JSON.parse(compacted.stdout).systemMessage, undefined, 'never in the middle of a session')
  assert.equal(mock.state.requests.length, 0, 'not a single network call')
})

test('the command in that line names the marketplace the plugin was installed from', () => {
  const root = (market) => ({ CLAUDE_PLUGIN_ROOT: `C:\\Users\\dev\\.claude\\plugins\\cache\\${market}\\memorysync\\1.7.0` })
  assert.equal(lib.configureCommand(root('memorysync')), '/plugin configure memorysync@memorysync')
  assert.equal(lib.configureCommand(root('claude-plugins-official')), '/plugin configure memorysync@claude-plugins-official')
  assert.equal(lib.configureCommand({ CLAUDE_PLUGIN_ROOT: '/home/dev/checkout/plugins/memorysync' }), '/plugin configure memorysync@memorysync')
  assert.equal(lib.configureCommand({}), '/plugin configure memorysync@memorysync')
})

test('the line about a missing key: once a day, three times at most, and again after a key was there', () => {
  const day = 24 * 60 * 60 * 1000
  const state = { sessions: {}, notices: {} }
  const user = { userId: 'dev', source: 'computer' }
  const say = (days, extra = {}) => lib.sessionNotice({ state, platform: 'claude', keySource: 'none', user, env: {}, now: 1e12 + days * day, ...extra })
  assert.ok(say(0))
  assert.equal(say(0.5), '')
  assert.ok(say(1.1))
  assert.ok(say(2.2))
  assert.equal(say(10), '', 'after three times only the status skill says it')
  assert.equal(say(11, { keySource: 'env' }), '', 'a key: nothing to say')
  assert.ok(say(12), 'the key is gone again: worth a line')
})

test('Cowork and cloud sessions: no line for the person, but the agent knows', async () => {
  const user = { userId: 'dev', source: 'computer' }
  const say = (env) => lib.sessionNotice({ state: { sessions: {}, notices: {} }, platform: 'claude', keySource: 'none', user, env })
  assert.ok(say({ CLAUDE_PLUGIN_ROOT: 'C:\\Users\\dev\\.claude\\plugins\\cache\\memorysync\\memorysync\\1.7.0' }))
  assert.equal(say({ CLAUDE_PLUGIN_ROOT: '/sessions/calm-brave-otter/mnt/.remote-plugins/plugin_01' }), '', 'no settings dialog there')
  assert.equal(say({ CLAUDE_CODE_REMOTE: 'true' }), '', 'it would come back in every new session')

  const { stdout } = await runHook('session-start.mjs', SESSION_START, { MEMORYSYNC_API_KEY: '', CLAUDE_CODE_REMOTE: 'true' })
  assert.deepEqual(JSON.parse(stdout), { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: lib.MEMORY_OFF } })
})

test('a refused API key is named as such', async () => {
  mock.state.outage = 401
  const { code, stdout } = await runHook('session-start.mjs', SESSION_START)
  assert.equal(code, 0)
  const { systemMessage, hookSpecificOutput } = JSON.parse(stdout)
  assert.equal(hookSpecificOutput.additionalContext, lib.MEMORY_OFF)
  assert.match(systemMessage, /did not accept the API key/)
  assert.match(systemMessage, /MEMORYSYNC_API_KEY/, 'the key came from the environment, so that is where to fix it')
  const { stdout: report } = await runHook('status.mjs', {})
  assert.match(report, /Last session start: .*refused \(HTTP 401\)/)
})

// ── the plugin's own settings (Claude Code `userConfig`) ──────────────

/** What Claude Code hands to a hook when the person filled in the plugin's settings. */
const SETTINGS = {
  MEMORYSYNC_API_KEY: '',
  MEMORYSYNC_USER_ID: '',
  CLAUDE_PLUGIN_OPTION_API_KEY: KEY,
  CLAUDE_PLUGIN_OPTION_USER_ID: 'me@example.com',
}

test('key and user ID from the plugin settings are enough for recall and saving', async () => {
  await runHook('session-start.mjs', SESSION_START, SETTINGS)
  const recall = mock.state.requests.find((r) => r.route === 'POST /v1/memory/recall')
  assert.equal(recall.headers['x-api-key'], KEY)
  assert.equal(recall.body.user_id, 'me@example.com')

  // The worker that sends the prompt runs detached and inherits the settings.
  await runHook('prompt.mjs', PROMPT_EVENT, { ...SETTINGS, MEMORYSYNC_PROMPT_RECALL: 'off' })
  const [sent] = await pollTurnRequests((all) => all.length >= 1)
  assert.equal(sent.headers['x-api-key'], KEY)
  assert.equal(sent.body.user_id, 'me@example.com')
})

test('the environment wins over the plugin settings, and an unfilled reference is no value', () => {
  assert.deepEqual(lib.resolveKey({ MEMORYSYNC_API_KEY: ' a ', CLAUDE_PLUGIN_OPTION_API_KEY: 'b' }), { key: 'a', source: 'env' })
  assert.deepEqual(lib.resolveKey({ MEMORYSYNC_API_KEY: '', CLAUDE_PLUGIN_OPTION_API_KEY: 'b' }), { key: 'b', source: 'option' })
  assert.deepEqual(lib.resolveKey({ MEMORYSYNC_API_KEY: '${MEMORYSYNC_API_KEY}' }), { key: null, source: 'none' })
  assert.deepEqual(lib.resolveUser({ MEMORYSYNC_USER_ID: 'x', CLAUDE_PLUGIN_OPTION_USER_ID: 'y' }), { userId: 'x', source: 'env' })
  assert.deepEqual(lib.resolveUser({ CLAUDE_PLUGIN_OPTION_USER_ID: 'y' }), { userId: 'y', source: 'option' })
  assert.deepEqual(lib.resolveUser({ MEMORYSYNC_USER_ID: '${env:MEMORYSYNC_USER_ID}' }), { userId: userInfo().username, source: 'computer' })
})

/** The header command, as Claude Code runs it: no plugin settings in its environment. */
function headerCommand(env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(SCRIPTS, 'mcp-headers.mjs')], {
      env: { ...process.env, MEMORYSYNC_USER_ID: '', CLAUDE_CONFIG_DIR: cacheDir, CLAUDE_PLUGIN_ROOT: '', ...env },
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.on('close', (code) => done({ code, headers: JSON.parse(out) }))
  })
}

test('the tools work for the same user as the hooks: environment, plugin settings, computer', async () => {
  const same = (userId) => ({ code: 0, headers: { 'X-End-User-ID': userId } })
  assert.deepEqual(await headerCommand({}), same(userInfo().username), 'nothing set: this computer, like the hooks')
  assert.deepEqual(await headerCommand({ MEMORYSYNC_USER_ID: 'dev-7' }), same('dev-7'))

  const config = (id, userId) => [id, { options: { user_id: userId } }]
  const save = (...entries) => writeFileSync(join(cacheDir, 'settings.json'), JSON.stringify({ pluginConfigs: Object.fromEntries(entries) }))
  save(config('other@memorysync', 'not-me'), config('memorysync@memorysync', 'me@example.com'))
  assert.deepEqual(await headerCommand({}), same('me@example.com'), 'the setting the hooks receive as an option')
  assert.deepEqual(await headerCommand({ MEMORYSYNC_USER_ID: 'dev-7' }), same('dev-7'), 'the environment wins here too')

  save(config('memorysync@memorysync', 'one@example.com'), config('memorysync@claude-plugins-official', 'two@example.com'))
  const root = '/home/dev/.claude/plugins/cache/claude-plugins-official/memorysync/1.7.0'
  assert.deepEqual(await headerCommand({ CLAUDE_PLUGIN_ROOT: root }), same('two@example.com'), 'installed twice: the settings of the copy that runs')

  writeFileSync(join(cacheDir, 'settings.json'), '{ not json')
  assert.deepEqual(await headerCommand({}), same(userInfo().username), 'an unreadable settings file never stops the tools')
  assert.deepEqual(await headerCommand({ MEMORYSYNC_USER_ID: 'Zo\u00eb' }), same(''), 'a name a header cannot carry is left out')
})

// ── one memory for the hooks and the tools ────────────────────────────

/** The kept state, the way an installation of 1.6.0 left the folder: caches, no state file. */
function forgetState() {
  for (const name of readdirSync(cacheDir)) if (name.startsWith('memorysync-state-')) rmSync(join(cacheDir, name))
}

test('after an update the first session says once which memory the tools use now', async () => {
  const unset = { MEMORYSYNC_USER_ID: '' }
  const fresh = await runHook('session-start.mjs', SESSION_START, unset)
  assert.equal(fresh.stdout, '', 'a new installation has nothing to be told')

  forgetState()
  const { stdout } = await runHook('session-start.mjs', SESSION_START, unset)
  const { systemMessage } = JSON.parse(stdout)
  assert.ok(systemMessage.includes(`"${userInfo().username}"`), 'names the user in use')
  assert.match(systemMessage, /tools now use the same memory as automatic saving/)
  assert.match(systemMessage, /sign-in e-mail as the user ID/)
  assert.equal((await runHook('session-start.mjs', SESSION_START, unset)).stdout, '', 'once')

  forgetState()
  assert.equal((await runHook('session-start.mjs', SESSION_START)).stdout, '', 'with a user ID both always used the same memory')
})

test('the kept state holds no API key and never breaks a session', async () => {
  await runHook('session-start.mjs', SESSION_START, SETTINGS)
  const [name] = readdirSync(cacheDir).filter((file) => file.startsWith('memorysync-state-'))
  const kept = readFileSync(join(cacheDir, name), 'utf8')
  assert.ok(!kept.includes(KEY), 'only the first characters of the key are kept')
  assert.equal(JSON.parse(kept).sessions.claude.keyStart, KEY.slice(0, 8))

  writeFileSync(join(cacheDir, name), '{ broken')
  const { code, stdout } = await runHook('session-start.mjs', SESSION_START)
  assert.equal(code, 0)
  assert.equal(stdout, '')
})

test('session-start respects CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC (zero requests)', async () => {
  const { code, stdout } = await runHook('session-start.mjs', SESSION_START, {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  })
  assert.equal(code, 0)
  assert.equal(stdout, '')
  assert.equal(mock.state.requests.length, 0, 'not a single network call')
})

test('session-start survives a dead server within its timeout, exit 0', async () => {
  const { code, stdout } = await runHook('session-start.mjs', SESSION_START, {
    MEMORYSYNC_BASE_URL: 'http://127.0.0.1:9',
  })
  assert.equal(code, 0)
  assert.equal(stdout, '')
})

test('session-start survives a 500, exit 0, no output', async () => {
  mock.state.failNext = 500
  const { code, stdout } = await runHook('session-start.mjs', SESSION_START)
  assert.equal(code, 0)
  assert.equal(stdout, '')
})

// ── prompt ────────────────────────────────────────────────────────────

const PROMPT_EVENT = {
  session_id: 'abc123',
  cwd: 'C:/work/demo',
  hook_event_name: 'UserPromptSubmit',
  prompt: 'what colour do I like for the dashboard theme?',
}

/** Cowork/remote mode sends inline, so the request is done when the hook exits. */
const INLINE = { CLAUDE_CODE_REMOTE: 'true', MEMORYSYNC_PROMPT_RECALL: 'off' }

test('prompt hook injects per-prompt recall and sends the prompt as a user turn', async () => {
  await seedFact('I love teal colour dashboards')
  const { code, stdout } = await runHook('prompt.mjs', PROMPT_EVENT)
  assert.equal(code, 0)
  const out = JSON.parse(stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit')
  assert.match(out.hookSpecificOutput.additionalContext, /teal/)

  const stored = await pollRows((r) => r.some((row) => row.text === PROMPT_EVENT.prompt))
  const fact = stored.find((row) => row.text === PROMPT_EVENT.prompt)
  assert.ok(fact, 'the detached worker sent the prompt and the mock extracted its fact')
  assert.equal(fact.source, 'claude-code')
  assert.deepEqual(fact.metadata, {
    session_id: 'claude::demo-project',
    project: 'demo-project',
    agent_session: 'abc123',
    write_origin: 'turn-extraction',
    turn_role: 'user',
  })

  const sent = turnRequests().find((r) => r.body.text === PROMPT_EVENT.prompt)
  assert.ok(sent, 'plain text, no role prefix')
  assert.equal(sent.body.role, 'user', 'explicit user role')
  assert.equal(
    sent.body.speaker,
    `human@claude::demo-project#h${lib.fnv1a64(`human:${PROMPT_EVENT.prompt}`)}`,
    'the cross-adapter seed scheme is unchanged',
  )
  assert.equal(sent.response.memory_id, null, 'no row per turn')
  assert.equal(sent.response.processing_status, 'distilling')
})

test('the seed hash is FNV-1a 64 (standard test vectors)', () => {
  assert.equal(lib.fnv1a64(''), 'cbf29ce484222325')
  assert.equal(lib.fnv1a64('a'), 'af63dc4c8601ec8c')
  assert.equal(lib.fnv1a64('foobar'), '85944171f73967e8')
})

test('short prompts skip recall but are still sent', async () => {
  const { code, stdout } = await runHook('prompt.mjs', { ...PROMPT_EVENT, prompt: 'yes do it' })
  assert.equal(code, 0)
  assert.equal(stdout, '', 'no recall for a 9-char prompt')
  const stored = await pollRows((r) => r.some((row) => row.text === 'yes do it'))
  assert.ok(stored.some((row) => row.text === 'yes do it'))
})

test('MEMORYSYNC_PROMPT_RECALL=off disables injection, keeps capture', async () => {
  const { code, stdout } = await runHook('prompt.mjs', PROMPT_EVENT, { MEMORYSYNC_PROMPT_RECALL: 'off' })
  assert.equal(code, 0)
  assert.equal(stdout, '')
  const stored = await pollRows((r) => r.some((row) => row.text === PROMPT_EVENT.prompt))
  assert.ok(stored.some((row) => row.text === PROMPT_EVENT.prompt))
})

test('replaying the same prompt is recognised server-side: already_exists, extracted once', async () => {
  await runHook('prompt.mjs', PROMPT_EVENT)
  await pollTurnRequests((sent) => sent.length >= 1)
  await runHook('prompt.mjs', PROMPT_EVENT)
  const sent = await pollTurnRequests((all) => all.length >= 2)
  assert.equal(sent.length, 2, 'both hook runs sent the prompt')
  assert.equal(sent[1].body.speaker, sent[0].body.speaker, 'deterministic seed')
  assert.equal(sent[0].response.already_exists, false)
  assert.equal(sent[1].response.already_exists, true, 'the replay is recognised')
  assert.equal(sent[1].response.processing_status, 'skipped_replay')
  assert.equal((await rows()).length, 1, 'one extraction, one fact')
})

test('Cowork/remote mode sends INLINE — the fact exists the moment the hook exits', async () => {
  const { code } = await runHook('prompt.mjs', PROMPT_EVENT, INLINE)
  assert.equal(code, 0)
  const all = await rows() // no polling: inline means already sent
  assert.ok(
    all.some((row) => row.text === PROMPT_EVENT.prompt),
    'no detached child to get reaped by a cloud sandbox',
  )
})

test('very long prompts are capped before sending, sent once', async () => {
  const long = 'teal dashboards everywhere '.repeat(1600) // ~43k chars
  const { code } = await runHook('prompt.mjs', { ...PROMPT_EVENT, prompt: long }, INLINE)
  assert.equal(code, 0)
  const sent = turnRequests()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].body.text.length, lib.MAX_TURN_CHARS + 1, 'capped, plus the ellipsis')
  assert.ok(sent[0].body.text.endsWith('…'))
  assert.equal((await rows()).length, 1)
})

// ── stop ──────────────────────────────────────────────────────────────

const STOP_EVENT = {
  session_id: 'abc123',
  cwd: 'C:/work/demo',
  hook_event_name: 'Stop',
  stop_hook_active: false,
  last_assistant_message: 'Teal it is — I set the dashboard theme to teal.',
}

test('stop hook sends nothing: assistant replies are not stored', async () => {
  for (const event of [
    STOP_EVENT,
    { ...STOP_EVENT, last_assistant_message: '' },
    { ...STOP_EVENT, last_assistant_message: 'x'.repeat(40000) },
  ]) {
    const { code, stdout } = await runHook('flush.mjs', event)
    assert.equal(code, 0)
    assert.equal(stdout, '')
  }
  assert.equal(mock.state.requests.length, 0, 'not a single request, not even tenant discovery')
  assert.equal((await rows()).length, 0)
})

test('the capture worker never sends a non-user turn', async () => {
  for (const role of ['ai', 'assistant', 'system']) {
    const { code } = await runHook('persist-turn.mjs', {}, workerPayload({ role, text: 'Teal it is.' }))
    assert.equal(code, 0, role)
  }
  assert.equal(mock.state.requests.length, 0)
})

// ── quota behaviour (both server modes) ───────────────────────────────

test('silent quota mode: hooks stay quiet, sessions unaffected, nothing stored', async () => {
  mock.state.quotaMode = 'silent'
  const start = await runHook('session-start.mjs', SESSION_START)
  const prompt = await runHook('prompt.mjs', PROMPT_EVENT)
  const stop = await runHook('flush.mjs', STOP_EVENT)
  assert.deepEqual([start.code, prompt.code, stop.code], [0, 0, 0])
  assert.equal(start.stdout, '', 'reads answer empty — no injection, no error')
  const sent = await pollTurnRequests((all) => all.length >= 1)
  assert.equal(sent[0].response.processing_status, 'skipped', 'acked without storing')
  assert.equal((await rows()).length, 0, 'writes acked without storing — and no error')
})

test('strict quota mode (evaluation keys): 429s never break anything', async () => {
  mock.state.quotaMode = 'strict'
  const start = await runHook('session-start.mjs', SESSION_START)
  const prompt = await runHook('prompt.mjs', PROMPT_EVENT)
  const stop = await runHook('flush.mjs', STOP_EVENT)
  assert.deepEqual([start.code, prompt.code, stop.code], [0, 0, 0])
  assert.equal(start.stdout, '')
  const sent = await pollTurnRequests((all) => all.length >= 1)
  assert.equal(sent[0].status, 429, 'the capture worker met the 429 and stayed silent')
})

// ── identity & scoping ────────────────────────────────────────────────

test('evaluation keys (403 on projects) fall back to the default tenant', async () => {
  mock.state.denyProjects = true
  const { code } = await runHook('prompt.mjs', PROMPT_EVENT, INLINE)
  assert.equal(code, 0)
  const all = await rows()
  assert.equal(all.length, 1)
  assert.equal(all[0].tenant_id, 'default')
})

test('tenant discovery is cached across hook processes', async () => {
  await runHook('prompt.mjs', PROMPT_EVENT, INLINE)
  await runHook('prompt.mjs', { ...PROMPT_EVENT, prompt: 'which font did we choose for the dashboard?' }, INLINE)
  const discoveries = mock.state.requests.filter((r) => r.route === 'GET /org/projects')
  assert.equal(discoveries.length, 1, 'second process reused the cache file')
  assert.equal(turnRequests().length, 2)
})

test('project scope resolves from a real git checkout (worktree-aware fallback chain)', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'ms-git-'))
  mkdirSync(join(repo, '.git'), { recursive: true })
  writeFileSync(
    join(repo, '.git', 'config'),
    '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = git@github.com:Acme/Web-App.git\n',
  )
  const { code } = await runHook('prompt.mjs', { ...PROMPT_EVENT, cwd: repo }, { ...INLINE, MEMORYSYNC_PROJECT: '' })
  assert.equal(code, 0)
  const all = await rows()
  assert.equal(all[0].metadata.project, 'github.com/acme/web-app', 'normalized remote, lowercased')
  assert.equal(all[0].metadata.session_id, 'claude::github.com/acme/web-app')
  rmSync(repo, { recursive: true, force: true })
})

test('malformed stdin never crashes a hook', async () => {
  for (const script of ['session-start.mjs', 'prompt.mjs', 'flush.mjs']) {
    const child = spawn(process.execPath, [join(SCRIPTS, script)], {
      env: { ...process.env, MEMORYSYNC_API_KEY: KEY, MEMORYSYNC_BASE_URL: mock.url, MEMORYSYNC_CACHE_DIR: cacheDir },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdin.write('this is not json {{{')
    child.stdin.end()
    const code = await new Promise((r) => child.on('close', r))
    assert.equal(code, 0, script)
  }
})

// ── version on the wire ───────────────────────────────────────────────

test('every request announces the plugin.json version in its User-Agent', async () => {
  const { version } = readJson('plugins', 'memorysync', '.claude-plugin', 'plugin.json')
  await runHook('session-start.mjs', SESSION_START)
  await runHook('prompt.mjs', PROMPT_EVENT, { CLAUDE_CODE_REMOTE: 'true' })
  const routes = new Set(mock.state.requests.map((r) => r.route))
  for (const route of ['GET /org/projects', 'POST /v1/memory/recall', 'POST /v1/memory/query', 'POST /v1/memory/add_turn']) {
    assert.ok(routes.has(route), `exercised ${route}`)
  }
  for (const request of mock.state.requests) {
    assert.equal(request.headers['user-agent'], `memorysync-claude-plugin/${version}`, request.route)
  }
})

test('PLUGIN_VERSION is the version every manifest of the plugin family declares', () => {
  const claudeMarketplace = readJson('.claude-plugin', 'marketplace.json')
  const cursorMarketplace = readJson('.cursor-plugin', 'marketplace.json')
  const declared = {
    'plugins/memorysync/.claude-plugin/plugin.json': readJson('plugins', 'memorysync', '.claude-plugin', 'plugin.json').version,
    '.claude-plugin/marketplace.json': claudeMarketplace.plugins.find((p) => p.name === 'memorysync').version,
    'plugins/memorysync/.cursor-plugin/plugin.json': readJson('plugins', 'memorysync', '.cursor-plugin', 'plugin.json').version,
    '.cursor-plugin/marketplace.json': cursorMarketplace.plugins.find((p) => p.name === 'memorysync').version,
    'plugins/memorysync/.codex-plugin/plugin.json': readJson('plugins', 'memorysync', '.codex-plugin', 'plugin.json').version,
  }
  for (const [manifest, version] of Object.entries(declared)) {
    assert.equal(version, lib.PLUGIN_VERSION, `${manifest} declares ${version}; scripts/lib.mjs PLUGIN_VERSION is ${lib.PLUGIN_VERSION}`)
  }
  assert.equal(lib.USER_AGENT, `memorysync-claude-plugin/${lib.PLUGIN_VERSION}`)
})

// ── status ────────────────────────────────────────────────────────────

test('status reports key, identity, scope and reachability', async () => {
  const { code, stdout } = await runHook('status.mjs', {})
  assert.equal(code, 0)
  assert.match(stdout, /API key \(MEMORYSYNC_API_KEY\): set/)
  assert.match(stdout, /User scope: user-1/)
  assert.match(stdout, /Project scope: demo-project/)
  assert.match(stdout, /API reachability: OK/)
})

test('status without a key explains exactly what to do', async () => {
  const { code, stdout } = await runHook('status.mjs', {}, { MEMORYSYNC_API_KEY: '' })
  assert.equal(code, 0)
  assert.match(stdout, /NOT SET — memory is off/)
  assert.match(stdout, /app\.memorysync\.io/)
  assert.match(stdout, /\/plugin configure memorysync@memorysync/)
})

test('status knows what was entered in the plugin settings, which a command does not receive', async () => {
  await runHook('session-start.mjs', SESSION_START, SETTINGS)
  const { stdout } = await runHook('status.mjs', {}, { MEMORYSYNC_API_KEY: '', MEMORYSYNC_USER_ID: '' })
  assert.match(stdout, /API key \(the plugin's settings\): set \(ms_test_…\)/)
  assert.match(stdout, /User scope: me@example\.com \(from the plugin's settings\)/)
  assert.match(stdout, /Last session start: 0 min ago, plugin \d+\.\d+\.\d+, memory answered/)
})

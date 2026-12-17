/**
 * Cursor / Claude plugin surfaces that people actually see in the UI:
 * display name, logo file, skill count, hook events.
 */

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const pluginRoot = join(root, 'plugins', 'memorysync')
const docsRoot = join(root, 'building-with-memorysync')

function readJson(...parts) {
  return JSON.parse(readFileSync(join(...parts), 'utf8'))
}

function skillDirs(plugin) {
  return readdirSync(join(plugin, 'skills')).filter((name) =>
    existsSync(join(plugin, 'skills', name, 'SKILL.md')),
  )
}

test('Cursor plugins use brand display names, not kebab-case identifiers', () => {
  const memory = readJson(pluginRoot, '.cursor-plugin', 'plugin.json')
  const docs = readJson(docsRoot, '.cursor-plugin', 'plugin.json')
  assert.equal(memory.name, 'memorysync')
  assert.equal(memory.displayName, 'MemorySync')
  assert.equal(docs.name, 'building-with-memorysync')
  assert.equal(docs.displayName, 'MemorySync Docs')
  assert.equal(memory.author.name, 'MemorySync')
  assert.equal(docs.author.name, 'MemorySync')
})

test('each plugin ships a real PNG logo next to the path its manifest names', () => {
  for (const plugin of [pluginRoot, docsRoot]) {
    const manifest = readJson(plugin, '.cursor-plugin', 'plugin.json')
    assert.equal(manifest.logo, 'assets/logo.png')
    const logo = join(plugin, manifest.logo)
    assert.ok(existsSync(logo), `${logo} missing`)
    assert.ok(statSync(logo).size > 1024, `${logo} looks empty`)
    const bytes = readFileSync(logo)
    assert.equal(bytes[0], 0x89)
    assert.equal(bytes[1], 0x50)
    assert.equal(bytes[2], 0x4e)
    assert.equal(bytes[3], 0x47)
  }
})

test('MemorySync ships 16+ skills with real, non-placeholder descriptions', () => {
  const names = skillDirs(pluginRoot)
  assert.ok(names.length >= 16, `expected >= 16 skills, got ${names.length}: ${names.join(', ')}`)
  for (const name of names) {
    const text = readFileSync(join(pluginRoot, 'skills', name, 'SKILL.md'), 'utf8')
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    assert.ok(fm, `${name} has frontmatter`)
    assert.match(fm[1], new RegExp(`^name:\\s*${name}\\s*$`, 'm'), `${name} name matches directory`)
    const description = fm[1].match(/^description:\s*(.+)$/m)
    assert.ok(description, `${name} has a description`)
    assert.ok(description[1].trim().length >= 60, `${name} description is too thin`)
    assert.doesNotMatch(description[1], /lorem|todo|placeholder|randomly/i)
  }
})

test('Cursor hooks cover 6+ lifecycle events with a written description', () => {
  const hooks = readJson(pluginRoot, 'hooks', 'cursor-hooks.json')
  const events = Object.keys(hooks.hooks)
  assert.ok(events.length >= 6, `expected >= 6 hook events, got ${events.join(', ')}`)
  for (const required of [
    'sessionStart',
    'beforeSubmitPrompt',
    'postToolUseFailure',
    'preCompact',
    'stop',
    'sessionEnd',
  ]) {
    assert.ok(events.includes(required), `missing ${required}`)
  }
  assert.ok((hooks.description || '').length >= 80, 'cursor-hooks.json needs a real description')
  assert.doesNotMatch(hooks.description, /lorem|todo|placeholder/i)
})

test('Cursor marketplace points at both plugins and keeps logo paths inside each plugin', () => {
  const marketplace = readJson(root, '.cursor-plugin', 'marketplace.json')
  assert.equal(marketplace.owner.name, 'MemorySync')
  const names = marketplace.plugins.map((p) => p.name)
  assert.deepEqual(names, ['memorysync', 'building-with-memorysync'])
  assert.equal(marketplace.plugins[0].source, './plugins/memorysync')
  assert.equal(marketplace.plugins[0].displayName, 'MemorySync')
  assert.equal(marketplace.plugins[1].source, './building-with-memorysync')
  assert.equal(marketplace.plugins[1].displayName, 'MemorySync Docs')
  for (const entry of marketplace.plugins) {
    assert.equal(entry.logo, 'assets/logo.png')
  }
})

test('the privacy skill says what the failed-command lookup sends', () => {
  // scripts/lib.mjs failureContext searches /v1/memory/query with the failed
  // command and the clipped text it printed (nothing is stored), unless
  // MEMORYSYNC_FAILURE_RECALL=off.
  const lib = readFileSync(join(pluginRoot, 'scripts', 'lib.mjs'), 'utf8')
  assert.ok(lib.includes('prompt: `${failure.command}\\n${failure.error}`'), 'the lookup sends the command and its output')
  const privacy = readFileSync(join(pluginRoot, 'skills', 'privacy', 'SKILL.md'), 'utf8')
  const notSent = privacy.split('\n').find((line) => line.startsWith('What they do not send')) || ''
  assert.doesNotMatch(notSent, /command output|secrets you did not type/, 'the never-sent list holds no exception')
  assert.ok(privacy.includes('MEMORYSYNC_FAILURE_RECALL=off'), 'the way to turn the lookup off is named')
})

test("the MCP configs name the hooks' end user in X-End-User-ID where the client can expand it", async () => {
  // With an API key the server acts for the end user in X-End-User-ID, the
  // one the hooks send as user_id (scripts/lib.mjs resolveUserId).
  const { resolveUserId } = await import('../plugins/memorysync/scripts/lib.mjs')
  // Claude Code expands ${NAME:-default}; Cursor expands ${env:NAME}, empty when unset.
  const claude = (value, env) => value.replace(/\$\{([A-Z_]+):-([^}]*)\}/g, (_, name, dflt) => env[name] || dflt)
  const cursor = (value, env) => value.replace(/\$\{env:([A-Z_]+)\}/g, (_, name) => env[name] || '')
  const claudeHeader = readJson(pluginRoot, '.mcp.json').mcpServers.memorysync.headers['X-End-User-ID']
  const cursorHeader = readJson(pluginRoot, '.cursor-mcp.json').mcpServers.memorysync.headers['X-End-User-ID']
  assert.ok(claudeHeader && cursorHeader, 'Claude Code and Cursor send X-End-User-ID')
  const env = { MEMORYSYNC_USER_ID: 'dev-7' }
  assert.equal(claude(claudeHeader, env), resolveUserId(env), 'Claude Code: same end user as the hooks')
  assert.equal(cursor(cursorHeader, env), resolveUserId(env), 'Cursor: same end user as the hooks')
  // Unset: a manifest cannot compute the hooks' OS-username fallback, so the
  // header is empty and the server keeps acting for the key's creator.
  assert.equal(claude(claudeHeader, {}), '')
  assert.equal(cursor(cursorHeader, {}), '')
  // Codex and Antigravity: their expansion cannot be verified here, so no header.
  assert.ok(!JSON.stringify(readJson(pluginRoot, '.codex-mcp.json')).includes('X-End-User-ID'))
  assert.ok(!JSON.stringify(readJson(root, 'antigravity', 'mcp_config.json')).includes('X-End-User-ID'))
})

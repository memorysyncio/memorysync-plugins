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

test("the MCP configs work for the hooks' end user, and never send an unfilled reference", async () => {
  // With an API key the server acts for the end user in X-End-User-ID, the
  // one the hooks send as user_id (scripts/lib.mjs resolveUser).
  const { resolveKey, resolveUser } = await import('../plugins/memorysync/scripts/lib.mjs')
  const claude = readJson(pluginRoot, '.mcp.json').mcpServers.memorysync
  const cursor = readJson(pluginRoot, '.cursor-mcp.json').mcpServers.memorysync
  const codex = readJson(pluginRoot, '.codex-mcp.json').mcpServers.memorysync

  // Claude Code fills ${user_config.x} from the plugin's settings first, then ${NAME:-default}.
  const fill = (value, env, settings = {}) =>
    value
      .replace(/\$\{user_config\.([a-z_]+)\}/g, (_, name) => settings[name] || '')
      .replace(/\$\{([A-Z_]+):-([^}]*)\}/g, (_, name, fallback) => env[name] || fallback)
  const hooks = (env, settings = {}) => {
    const all = { ...env, CLAUDE_PLUGIN_OPTION_API_KEY: settings.api_key, CLAUDE_PLUGIN_OPTION_USER_ID: settings.user_id }
    return { key: resolveKey(all).key || '', user: resolveUser(all) }
  }
  const env = { MEMORYSYNC_API_KEY: 'k-env', MEMORYSYNC_USER_ID: 'dev-7' }
  const settings = { api_key: 'k-set', user_id: 'me@example.com' }
  for (const [e, s] of [[env, {}], [{}, settings], [env, settings]]) {
    assert.equal(fill(claude.headers['X-API-Key'], e, s), hooks(e, s).key, 'Claude Code: the key of the hooks')
    assert.equal(fill(claude.headers['X-End-User-ID'], e, s), hooks(e, s).user.userId, 'Claude Code: the user of the hooks')
  }
  // Nothing set: the header command names this computer's user, as the hooks do.
  assert.equal(fill(claude.headers['X-End-User-ID'], {}), '')
  assert.equal(claude.headersHelper, 'node "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-headers.mjs"')
  assert.ok(existsSync(join(pluginRoot, 'scripts', 'mcp-headers.mjs')))

  // Cursor fills ${NAME:-default}. An unset ${env:NAME} it would send as
  // written, and every fact saved with the tools would belong to an end
  // user of that name.
  assert.equal(fill(cursor.headers['X-API-Key'], env), 'k-env')
  assert.equal(fill(cursor.headers['X-End-User-ID'], env), 'dev-7')
  for (const value of Object.values(cursor.headers)) assert.equal(fill(value, {}), '')

  // Codex takes the names of the variables and leaves a header out when its
  // variable is not set, so a person without a key can sign in instead.
  assert.deepEqual(codex.env_http_headers, { 'X-API-Key': 'MEMORYSYNC_API_KEY', 'X-End-User-ID': 'MEMORYSYNC_USER_ID' })
  assert.equal(codex.bearer_token_env_var, undefined, 'Codex refuses the server when that variable is missing')
})

test('the settings a person can fill in are optional and declared for every reference', () => {
  const { userConfig } = readJson(pluginRoot, '.claude-plugin', 'plugin.json')
  assert.deepEqual(Object.keys(userConfig), ['api_key', 'user_id'])
  assert.equal(userConfig.api_key.sensitive, true)
  for (const [name, option] of Object.entries(userConfig)) {
    assert.equal(option.type, 'string', name)
    assert.ok(option.title && option.description, name)
    // Claude Code does not load the MCP servers of a plugin with an empty
    // required option: whoever uses the environment variables would lose
    // the tools with the update.
    assert.notEqual(option.required, true, `${name} stays optional`)
    // Cowork never asks for the values, and ignores a server that refers
    // to one without a default.
    assert.equal(option.default, '', `${name} has an empty default`)
  }
  const { variables } = readJson(pluginRoot, '.cursor-plugin', 'plugin.json')
  const used = JSON.stringify(readJson(pluginRoot, '.cursor-mcp.json')).matchAll(/\$\{([A-Z_]+)/g)
  assert.deepEqual([...used].map((m) => m[1]).sort(), Object.keys(variables.properties).sort())
  assert.equal(variables.required, undefined)
})

test('every hook command starts a script that exists, with a path its host fills in', () => {
  const commands = {
    'hooks.json': '${CLAUDE_PLUGIN_ROOT}',
    'cursor-hooks.json': '${CURSOR_PLUGIN_ROOT}', // Cursor fills this name (and Claude's), not ${PLUGIN_ROOT}
    'codex-hooks.json': '${PLUGIN_ROOT}',
  }
  for (const [file, root] of Object.entries(commands)) {
    const text = readFileSync(join(pluginRoot, 'hooks', file), 'utf8')
    const paths = [...text.matchAll(/(\$\{[A-Z_]+\})\/(scripts\/[a-z-]+\.mjs)/g)]
    assert.ok(paths.length >= 4, `${file}: ${paths.length} commands`)
    for (const [, name, script] of paths) {
      assert.equal(name, root, file)
      assert.ok(existsSync(join(pluginRoot, script)), `${file}: ${script}`)
    }
  }
})

test('both plugins carry their licence', () => {
  for (const plugin of [pluginRoot, docsRoot]) assert.match(readFileSync(join(plugin, 'LICENSE'), 'utf8'), /^MIT License/)
})

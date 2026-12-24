#!/usr/bin/env node
/**
 * Claude Code `headersHelper` of the plugin's MCP server: names the end
 * user the tools work for, resolved exactly as the hooks resolve it, so
 * the tools find what automatic saving stored and the other way round.
 *
 * Order: MEMORYSYNC_USER_ID, then the user ID in the plugin's own
 * settings, then this computer's user name. Claude Code gives a header
 * command neither the plugin's settings nor `${user_config.…}`, so the
 * user ID is read from the settings file Claude Code keeps it in.
 *
 * It prints one header and never a credential: the API key travels in the
 * server's own `headers`. A name that does not fit into a header is sent
 * empty, which leaves the tools with the API key owner's memory.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { headerSafe, resolveUser, settingText } from './lib.mjs'

function savedUserId(env) {
  try {
    const settings = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'), 'utf8'))
    const root = String(env.CLAUDE_PLUGIN_ROOT || '').replace(/\\/g, '/')
    const mine = Object.entries(settings.pluginConfigs || {}).filter(([id]) => id.startsWith('memorysync@'))
    const [, config] = mine.find(([id]) => root.includes(`/cache/${id.slice('memorysync@'.length)}/`)) || mine[0] || []
    return settingText(config && config.options && config.options.user_id)
  } catch {
    return ''
  }
}

const { userId } = resolveUser({ ...process.env, CLAUDE_PLUGIN_OPTION_USER_ID: savedUserId(process.env) })
process.stdout.write(JSON.stringify({ 'X-End-User-ID': headerSafe(userId) ? userId : '' }))

import Router from '@koa/router'
import axios from 'axios'
import { readFile, writeFile, chmod } from 'fs/promises'
import { existsSync } from 'fs'
import { resolve } from 'path'
import { homedir } from 'os'
import YAML from 'js-yaml'
import { restartGateway } from '../services/hermes-cli'

const envPath = resolve(homedir(), '.hermes/.env')
const hermesConfigPath = resolve(homedir(), '.hermes/config.yaml')
const agentsDir = resolve(homedir(), '.hermes/agents')
const ILINK_BASE = 'https://ilinkai.weixin.qq.com'

export const weixinRoutes = new Router()

function getAgentPath(id: string) {
  return resolve(agentsDir, `${id}.yaml`)
}

interface WeixinAccountEntry {
  account_id?: string
  token?: string
  base_url?: string
  cdn_base_url?: string
}

function normalizeWeixinAccountEntry(value: unknown): WeixinAccountEntry | null {
  if (!value || typeof value !== 'object') return null
  const entry = value as Record<string, unknown>
  const account_id = String(entry.account_id || '').trim()
  const token = String(entry.token || '').trim()
  const base_url = String(entry.base_url || '').trim().replace(/\/+$/, '')
  const cdn_base_url = String(entry.cdn_base_url || '').trim().replace(/\/+$/, '')
  if (!account_id && !token) return null

  const normalized: WeixinAccountEntry = {}
  if (account_id) normalized.account_id = account_id
  if (token) normalized.token = token
  if (base_url) normalized.base_url = base_url
  if (cdn_base_url) normalized.cdn_base_url = cdn_base_url
  return normalized
}

function mergeWeixinAccountEntries(...groups: unknown[]): WeixinAccountEntry[] {
  const merged = new Map<string, WeixinAccountEntry>()
  const anonymous: WeixinAccountEntry[] = []

  for (const group of groups) {
    const entries = Array.isArray(group) ? group : [group]
    for (const rawEntry of entries) {
      const entry = normalizeWeixinAccountEntry(rawEntry)
      if (!entry) continue

      const key = entry.account_id || (entry.token ? `token:${entry.token}` : '')
      if (!key) {
        anonymous.push(entry)
        continue
      }

      const existing = merged.get(key) || {}
      merged.set(key, {
        account_id: existing.account_id || entry.account_id,
        token: existing.token || entry.token,
        base_url: existing.base_url || entry.base_url,
        cdn_base_url: existing.cdn_base_url || entry.cdn_base_url,
      })
    }
  }

  return [...Array.from(merged.values()), ...anonymous]
}

function getWeixinAccountEntries(credentials: Record<string, any> | undefined): WeixinAccountEntry[] {
  const current = credentials && typeof credentials === 'object' ? credentials : {}
  const extra = current.extra && typeof current.extra === 'object'
    ? current.extra as Record<string, any>
    : {}

  return mergeWeixinAccountEntries(
    {
      account_id: extra.account_id,
      token: current.token || extra.token,
      base_url: extra.base_url,
      cdn_base_url: extra.cdn_base_url,
    },
    Array.isArray(extra.accounts) ? extra.accounts : [],
  )
}

function upsertWeixinAccountEntry(
  existingEntries: WeixinAccountEntry[],
  rawEntry: WeixinAccountEntry,
): WeixinAccountEntry[] {
  const nextEntry = normalizeWeixinAccountEntry(rawEntry)
  if (!nextEntry) return existingEntries

  const key = nextEntry.account_id || (nextEntry.token ? `token:${nextEntry.token}` : '')
  if (!key) return existingEntries

  const existingMatch = existingEntries.find((entry) => {
    const entryKey = entry.account_id || (entry.token ? `token:${entry.token}` : '')
    return entryKey === key
  })
  const remaining = existingEntries.filter((entry) => {
    const entryKey = entry.account_id || (entry.token ? `token:${entry.token}` : '')
    return entryKey !== key
  })
  return [...remaining, {
    ...existingMatch,
    ...nextEntry,
  }]
}

function buildWeixinCredentials(
  primaryEntry: WeixinAccountEntry | undefined,
  accountEntries: WeixinAccountEntry[],
  existingCredentials?: Record<string, any>,
): Record<string, any> {
  const current = existingCredentials && typeof existingCredentials === 'object'
    ? JSON.parse(JSON.stringify(existingCredentials))
    : {}
  const currentExtra = current.extra && typeof current.extra === 'object'
    ? current.extra as Record<string, any>
    : {}
  const nextExtra: Record<string, any> = { ...currentExtra }

  if (primaryEntry?.token) current.token = primaryEntry.token
  else delete current.token

  if (primaryEntry?.account_id) nextExtra.account_id = primaryEntry.account_id
  else delete nextExtra.account_id

  if (primaryEntry?.base_url) nextExtra.base_url = primaryEntry.base_url
  else delete nextExtra.base_url

  if (primaryEntry?.cdn_base_url) nextExtra.cdn_base_url = primaryEntry.cdn_base_url
  else delete nextExtra.cdn_base_url

  if (accountEntries.length > 0) nextExtra.accounts = accountEntries
  else delete nextExtra.accounts

  current.extra = nextExtra
  return current
}

async function saveEnvValue(key: string, value: string): Promise<void> {
  let raw = ''
  try {
    raw = await readFile(envPath, 'utf-8')
  } catch {
    raw = ''
  }

  const remove = !value
  const lines = raw.split('\n')
  let found = false
  const result: string[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('#')) {
      if (trimmed.startsWith(`# ${key}=`)) {
        if (!remove) result.push(`${key}=${value}`)
        found = true
      } else {
        result.push(line)
      }
      continue
    }

    const eqIdx = trimmed.indexOf('=')
    if (eqIdx !== -1 && trimmed.slice(0, eqIdx).trim() === key) {
      if (!remove) result.push(`${key}=${value}`)
      found = true
      continue
    }

    result.push(line)
  }

  if (!found && !remove) {
    result.push(`${key}=${value}`)
  }

  const output = result.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '') + '\n'
  await writeFile(envPath, output, 'utf-8')
}

async function readEnvValues(): Promise<Record<string, string>> {
  try {
    const raw = await readFile(envPath, 'utf-8')
    const values: Record<string, string> = {}
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eqIdx = trimmed.indexOf('=')
      if (eqIdx === -1) continue
      const key = trimmed.slice(0, eqIdx).trim()
      const value = trimmed.slice(eqIdx + 1).trim()
      if (key) values[key] = value
    }
    return values
  } catch {
    return {}
  }
}

async function saveGlobalWeixinCredentials(values: { account_id: string; token: string; base_url?: string }) {
  const envValues = await readEnvValues()
  const configRaw = existsSync(hermesConfigPath) ? await readFile(hermesConfigPath, 'utf-8') : ''
  const config = (YAML.load(configRaw) as Record<string, any>) || {}
  const currentWeixin = config.weixin && typeof config.weixin === 'object'
    ? JSON.parse(JSON.stringify(config.weixin))
    : {}

  const currentPrimary = normalizeWeixinAccountEntry({
    account_id: envValues.WEIXIN_ACCOUNT_ID,
    token: envValues.WEIXIN_TOKEN,
    base_url: envValues.WEIXIN_BASE_URL,
    cdn_base_url: currentWeixin.cdn_base_url,
  })
  const mergedAccounts = upsertWeixinAccountEntry(
    mergeWeixinAccountEntries(currentPrimary, Array.isArray(currentWeixin.accounts) ? currentWeixin.accounts : []),
    values,
  )
  const preservedPrimaryId = String(envValues.WEIXIN_ACCOUNT_ID || '').trim()
  const primaryEntry = preservedPrimaryId
    ? mergedAccounts.find(entry => entry.account_id === preservedPrimaryId) || mergedAccounts[0]
    : mergedAccounts[0]

  await saveEnvValue('WEIXIN_ACCOUNT_ID', String(primaryEntry?.account_id || values.account_id || ''))
  await saveEnvValue('WEIXIN_TOKEN', String(primaryEntry?.token || values.token || ''))
  await saveEnvValue('WEIXIN_BASE_URL', String(primaryEntry?.base_url || values.base_url || ''))

  currentWeixin.accounts = mergedAccounts
  delete currentWeixin.account_id
  delete currentWeixin.token
  delete currentWeixin.base_url
  delete currentWeixin.cdn_base_url
  config.weixin = currentWeixin

  const yamlStr = YAML.dump(config, {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  })
  await writeFile(hermesConfigPath, yamlStr, 'utf-8')
}

async function loadAgentPlatformConfigs(id: string): Promise<Record<string, any> | null> {
  if (id === 'hermes-main') return null
  const path = getAgentPath(id)
  if (!existsSync(path)) return null
  const raw = await readFile(path, 'utf-8')
  const parsed = (YAML.load(raw) as Record<string, any>) || {}
  return parsed
}

async function saveAgentWeixinCredentials(id: string, values: { account_id: string; token: string; base_url?: string }) {
  const parsed = await loadAgentPlatformConfigs(id)
  if (!parsed) throw new Error('Agent not found')

  const current = (parsed.platform_configs || {}) as Record<string, any>
  const existingWeixin = current.weixin || {}
  const existingCredentials = existingWeixin.credentials || {}
  const existingExtra = existingCredentials.extra || {}
  const existingAccounts = getWeixinAccountEntries(existingCredentials)
  const mergedAccounts = upsertWeixinAccountEntry(existingAccounts, values)
  const currentPrimaryId = String(existingExtra.account_id || '').trim()
  const primaryEntry = currentPrimaryId
    ? mergedAccounts.find(entry => entry.account_id === currentPrimaryId) || mergedAccounts[0]
    : mergedAccounts[0]

  parsed.platform_configs = {
    ...current,
    weixin: {
      ...existingWeixin,
      credentials: buildWeixinCredentials(primaryEntry, mergedAccounts, existingCredentials),
    },
  }

  const nextYaml = YAML.dump(parsed, {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  })
  await writeFile(getAgentPath(id), nextYaml, 'utf-8')
}

// GET /api/weixin/qrcode — legacy global QR code flow
weixinRoutes.get('/api/weixin/qrcode', async (ctx) => {
  try {
    const res = await axios.get(`${ILINK_BASE}/ilink/bot/get_bot_qrcode`, {
      params: { bot_type: 3 },
      timeout: 15000,
    })
    const data = res.data
    if (!data || !data.qrcode) {
      ctx.status = 500
      ctx.body = { error: 'Failed to get QR code' }
      return
    }
    ctx.body = {
      qrcode: data.qrcode,
      qrcode_url: data.qrcode_img_content,
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message || 'Failed to connect to iLink API' }
  }
})

// GET /api/agents/:id/weixin/qrcode — agent-specific QR code flow
weixinRoutes.get('/api/agents/:id/weixin/qrcode', async (ctx) => {
  const { id } = ctx.params
  const agent = id === 'hermes-main' ? {} : await loadAgentPlatformConfigs(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  try {
    const res = await axios.get(`${ILINK_BASE}/ilink/bot/get_bot_qrcode`, {
      params: { bot_type: 3 },
      timeout: 15000,
    })
    const data = res.data
    if (!data || !data.qrcode) {
      ctx.status = 500
      ctx.body = { error: 'Failed to get QR code' }
      return
    }
    ctx.body = {
      qrcode: data.qrcode,
      qrcode_url: data.qrcode_img_content,
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message || 'Failed to connect to iLink API' }
  }
})

// GET /api/weixin/qrcode/status — legacy poll
weixinRoutes.get('/api/weixin/qrcode/status', async (ctx) => {
  const qrcode = ctx.query.qrcode as string
  if (!qrcode) {
    ctx.status = 400
    ctx.body = { error: 'Missing qrcode parameter' }
    return
  }

  try {
    const res = await axios.get(`${ILINK_BASE}/ilink/bot/get_qrcode_status`, {
      params: { qrcode },
      timeout: 35000,
    })
    const data = res.data
    const status = data?.status || 'wait'
    ctx.body = { status }

    if (status === 'confirmed') {
      ctx.body = {
        status: 'confirmed',
        account_id: data.ilink_bot_id,
        token: data.bot_token,
        base_url: data.baseurl,
      }
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message || 'Failed to poll QR status' }
  }
})

// GET /api/agents/:id/weixin/qrcode/status — agent-specific poll and persist
weixinRoutes.get('/api/agents/:id/weixin/qrcode/status', async (ctx) => {
  const { id } = ctx.params
  const qrcode = ctx.query.qrcode as string
  if (!qrcode) {
    ctx.status = 400
    ctx.body = { error: 'Missing qrcode parameter' }
    return
  }

  const agent = id === 'hermes-main' ? {} : await loadAgentPlatformConfigs(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  try {
    const res = await axios.get(`${ILINK_BASE}/ilink/bot/get_qrcode_status`, {
      params: { qrcode },
      timeout: 35000,
    })
    const data = res.data
    const status = data?.status || 'wait'

    if (status === 'confirmed') {
      const creds = {
        account_id: data.ilink_bot_id,
        token: data.bot_token,
        base_url: data.baseurl,
      }
      if (id === 'hermes-main') {
        await saveGlobalWeixinCredentials(creds)
      } else {
        await saveAgentWeixinCredentials(id, creds)
      }
      await restartGateway()
      ctx.body = {
        status: 'confirmed',
        account_id: data.ilink_bot_id,
        token: data.bot_token,
        base_url: data.baseurl,
      }
      return
    }

    ctx.body = { status }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message || 'Failed to poll QR status' }
  }
})

// POST /api/weixin/save — legacy global save to .env
weixinRoutes.post('/api/weixin/save', async (ctx) => {
  const { account_id, token, base_url } = ctx.request.body as {
    account_id: string
    token: string
    base_url?: string
  }

  if (!account_id || !token) {
    ctx.status = 400
    ctx.body = { error: 'Missing account_id or token' }
    return
  }

  try {
    await saveGlobalWeixinCredentials({ account_id, token, base_url })
    try { await chmod(envPath, 0o600) } catch {}
    await restartGateway()

    ctx.body = { success: true }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

import Router from '@koa/router'
import { readFile, writeFile, mkdir, stat, readdir, cp } from 'fs/promises'
import { dirname, resolve, join } from 'path'
import { homedir } from 'os'
import { existsSync } from 'fs'
import YAML from 'js-yaml'
import { restartGateway } from '../services/hermes-cli'
import { PROVIDER_PRESETS } from '../shared/providers'

const agentsDir = resolve(homedir(), '.hermes/agents')
const logsDir = resolve(homedir(), '.hermes', 'logs')
const hermesHome = resolve(homedir(), '.hermes')
const openClawHome = resolve(homedir(), '.openclaw')
const hermesAgentWorkspacesDir = resolve(hermesHome, 'agent-workspaces')
const hermesConfigPath = resolve(hermesHome, 'config.yaml')
const hermesEnvPath = resolve(hermesHome, '.env')
const channelDirectoryPath = resolve(hermesHome, 'channel_directory.json')
const HERMES_MAIN_AGENT_ID = 'hermes-main'

const GLOBAL_PLATFORM_SECTIONS = new Set([
  'telegram', 'discord', 'slack', 'whatsapp', 'matrix',
  'weixin', 'wecom', 'feishu', 'dingtalk',
])

const envPlatformMap: Record<string, [string, string]> = {
  TELEGRAM_BOT_TOKEN: ['telegram', 'token'],
  DISCORD_BOT_TOKEN: ['discord', 'token'],
  SLACK_BOT_TOKEN: ['slack', 'token'],
  MATRIX_ACCESS_TOKEN: ['matrix', 'token'],
  MATRIX_HOMESERVER: ['matrix', 'extra.homeserver'],
  FEISHU_APP_ID: ['feishu', 'extra.app_id'],
  FEISHU_APP_SECRET: ['feishu', 'extra.app_secret'],
  DINGTALK_CLIENT_ID: ['dingtalk', 'extra.client_id'],
  DINGTALK_CLIENT_SECRET: ['dingtalk', 'extra.client_secret'],
  DINGTALK_APP_KEY: ['dingtalk', 'extra.app_key'],
  WECOM_BOT_ID: ['wecom', 'extra.bot_id'],
  WECOM_SECRET: ['wecom', 'extra.secret'],
  WEIXIN_TOKEN: ['weixin', 'token'],
  WEIXIN_ACCOUNT_ID: ['weixin', 'extra.account_id'],
  WEIXIN_BASE_URL: ['weixin', 'extra.base_url'],
  WHATSAPP_ENABLED: ['whatsapp', 'enabled'],
}

const platformEnvMap: Record<string, Record<string, string>> = {}
for (const [envVar, [platform, configPath]] of Object.entries(envPlatformMap)) {
  if (!platformEnvMap[platform]) platformEnvMap[platform] = {}
  platformEnvMap[platform][configPath] = envVar
}

async function ensureAgentsDir() {
  if (!existsSync(agentsDir)) {
    await mkdir(agentsDir, { recursive: true })
  }
  if (!existsSync(hermesAgentWorkspacesDir)) {
    await mkdir(hermesAgentWorkspacesDir, { recursive: true })
  }
}

interface AgentConfig {
  id: string
  name: string
  description?: string
  category?: string
  emoji?: string
  system?: string
  workspace?: string
  model?: string
  provider?: string
  skills: string[]
  tools?: string[]
  channel_bindings?: Record<string, string[]>
  platform_configs?: Record<string, AgentPlatformConfig>
  enabled: boolean
  status: 'running' | 'stopped' | 'starting' | 'stopping'
  created_at?: number
  updated_at?: number
  config: Record<string, any>
  profile?: AgentProfile
  readOnly?: boolean
}

interface AgentPlatformConfig {
  credentials?: Record<string, any>
  settings?: Record<string, any>
}

interface AgentResource {
  key: string
  label: string
  type: 'file' | 'directory'
  path: string
  exists: boolean
  preview?: string
  item_count?: number
  items?: string[]
}

interface AgentProfile {
  source: 'openclaw' | 'hermes' | 'custom'
  workspace_path?: string
  source_root?: string
  memory_paths: string[]
  skill_bindings: string[]
  tools: string[]
  resources: AgentResource[]
}

interface AgentEditorSection {
  key: 'system' | 'soul' | 'identity' | 'agents' | 'memory'
  label: string
  path?: string
  content: string
  editable: boolean
  mtime?: number | null
}

interface ChannelOptionGroup {
  platform: string
  label: string
  channels: Array<{
    label: string
    value: string
    source: string
  }>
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

function splitWeixinScopedChannelValue(value: string | undefined): { accountId?: string; chatId: string } {
  const rawValue = String(value || '').trim()
  const match = rawValue.match(/^([^:\s]+@im\.bot)::(.+)$/)
  if (!match) return { chatId: rawValue }
  return {
    accountId: String(match[1] || '').trim(),
    chatId: String(match[2] || '').trim(),
  }
}

function normalizeWeixinAccountIds(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) {
    return value.map(item => String(item || '').trim()).filter(Boolean)
  }
  const normalized = String(value || '').trim()
  return normalized ? [normalized] : []
}

function getWeixinAccountEntriesFromCredentials(credentials: Record<string, any> | undefined): WeixinAccountEntry[] {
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

function normalizeWeixinCredentials(credentials: Record<string, any> | undefined): Record<string, any> {
  const current = credentials && typeof credentials === 'object'
    ? JSON.parse(JSON.stringify(credentials))
    : {}
  const extra = current.extra && typeof current.extra === 'object'
    ? { ...current.extra }
    : {}
  const accountEntries = getWeixinAccountEntriesFromCredentials(current)
  const preferredPrimaryId = String(extra.account_id || '').trim()
  const primaryEntry = preferredPrimaryId
    ? accountEntries.find(entry => entry.account_id === preferredPrimaryId) || accountEntries[0]
    : accountEntries[0]

  if (primaryEntry?.token) current.token = primaryEntry.token
  if (!primaryEntry?.token) delete current.token

  if (primaryEntry?.account_id) extra.account_id = primaryEntry.account_id
  else delete extra.account_id

  if (primaryEntry?.base_url) extra.base_url = primaryEntry.base_url
  else delete extra.base_url

  if (primaryEntry?.cdn_base_url) extra.cdn_base_url = primaryEntry.cdn_base_url
  else delete extra.cdn_base_url

  if (accountEntries.length > 0) extra.accounts = accountEntries
  else delete extra.accounts

  current.extra = extra
  return current
}

function formatWeixinChannelLabel(value: string, fallbackLabel?: string): string {
  const rawValue = String(value || '').trim()
  const rawLabel = String(fallbackLabel || rawValue).trim()
  const match = rawValue.match(/^([^:\s]+@im\.bot)::(.+)$/)
  if (!match) return rawLabel || rawValue
  const accountId = match[1]
  const chatId = match[2]
  const shortAccount = accountId.slice(0, 8)
  if (rawLabel && rawLabel !== rawValue) {
    return `${rawLabel} · ${shortAccount}`
  }
  return `${chatId} · ${shortAccount}`
}

function formatChannelLabel(platform: string, value: string, fallbackLabel?: string): string {
  if (platform === 'weixin') {
    return formatWeixinChannelLabel(value, fallbackLabel)
  }
  return String(fallbackLabel || value || '').trim()
}

function scopeWeixinChannelValue(accountIds: string | string[] | undefined, value: string): string {
  const normalizedAccountIds = normalizeWeixinAccountIds(accountIds)
  const { accountId, chatId } = splitWeixinScopedChannelValue(value)
  if (accountId && chatId) return `${accountId}::${chatId}`
  if (!chatId || normalizedAccountIds.length !== 1) return chatId
  return `${normalizedAccountIds[0]}::${chatId}`
}

function getWeixinAccountIds(platformConfigs: Record<string, AgentPlatformConfig>): string[] {
  return getWeixinAccountEntriesFromCredentials(platformConfigs.weixin?.credentials)
    .map(entry => String(entry.account_id || '').trim())
    .filter(Boolean)
}

function getWeixinAccountId(platformConfigs: Record<string, AgentPlatformConfig>): string {
  return getWeixinAccountIds(platformConfigs)[0] || ''
}

function scopeWeixinChannelValues(accountIds: string | string[] | undefined, values: string[]): string[] {
  const seen = new Set<string>()
  return values
    .map(value => scopeWeixinChannelValue(accountIds, value))
    .filter((value) => {
      if (!value || seen.has(value)) return false
      seen.add(value)
      return true
    })
}

function expandWeixinChannelValuesForAccounts(accountIds: string[], value: string): string[] {
  const { accountId, chatId } = splitWeixinScopedChannelValue(value)
  if (!chatId) return []
  if (accountId) {
    if (accountIds.length > 0 && !accountIds.includes(accountId)) return []
    return [`${accountId}::${chatId}`]
  }
  if (accountIds.length <= 1) {
    return [scopeWeixinChannelValue(accountIds, chatId)].filter(Boolean)
  }
  return accountIds.map(currentAccountId => `${currentAccountId}::${chatId}`)
}

function scopeWeixinChannelBindings(
  channelBindings: Record<string, string[]>,
  platformConfigs: Record<string, AgentPlatformConfig>,
): Record<string, string[]> {
  const nextBindings = normalizeChannelBindings(channelBindings)
  const weixinAccountIds = getWeixinAccountIds(platformConfigs)
  if (!nextBindings.weixin?.length) return nextBindings

  return {
    ...nextBindings,
    weixin: scopeWeixinChannelValues(weixinAccountIds, nextBindings.weixin),
  }
}

function getAgentPath(id: string) {
  return resolve(agentsDir, `${id}.yaml`)
}

function normalizeStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(item => String(item || '').trim()).filter(Boolean)
  }
  if (typeof value === 'string') {
    return value.split(',').map(item => item.trim()).filter(Boolean)
  }
  return []
}

function normalizeChannelBindings(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([platform, entries]) => [platform, normalizeStringList(entries)])
      .filter(([, entries]) => entries.length > 0),
  )
}

function normalizePlatformConfigs(value: unknown): Record<string, AgentPlatformConfig> {
  if (!value || typeof value !== 'object') return {}

  const normalizedConfigs = Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry && typeof entry === 'object')
      .map(([platform, entry]) => {
        const config = entry as Record<string, unknown>
        return [platform, {
          credentials: config.credentials && typeof config.credentials === 'object'
            ? JSON.parse(JSON.stringify(config.credentials))
            : {},
          settings: config.settings && typeof config.settings === 'object'
            ? JSON.parse(JSON.stringify(config.settings))
            : {},
        } satisfies AgentPlatformConfig]
      }),
  )

  if (normalizedConfigs.weixin) {
    const currentWeixinConfig = normalizedConfigs.weixin
    const normalizedWeixinCredentials = normalizeWeixinCredentials(currentWeixinConfig.credentials || {})
    const currentSettings = currentWeixinConfig.settings || {}
    const weixinAccountIds = getWeixinAccountEntriesFromCredentials(normalizedWeixinCredentials)
      .map(entry => String(entry.account_id || '').trim())
      .filter(Boolean)
    const scopedFreeResponseChats = scopeWeixinChannelValues(
      weixinAccountIds,
      normalizeStringList(currentSettings.free_response_chats),
    )
    const nextWeixinSettings = { ...currentSettings }
    if (scopedFreeResponseChats.length > 0) {
      nextWeixinSettings.free_response_chats = scopedFreeResponseChats
    } else {
      delete nextWeixinSettings.free_response_chats
    }

    normalizedConfigs.weixin = {
      credentials: normalizedWeixinCredentials,
      settings: nextWeixinSettings,
    }
  }

  return normalizedConfigs
}

const CHANNEL_BINDING_SETTING_KEYS: Record<string, string> = {
  telegram: 'free_response_chats',
  discord: 'free_response_channels',
  slack: 'free_response_channels',
  whatsapp: 'free_response_chats',
  matrix: 'free_response_rooms',
  feishu: 'free_response_chats',
  dingtalk: 'free_response_chats',
  weixin: 'free_response_chats',
  wecom: 'free_response_chats',
}

function extractChannelBindingsFromPlatformConfigs(platformConfigs: Record<string, AgentPlatformConfig>): Record<string, string[]> {
  const entries = Object.entries(CHANNEL_BINDING_SETTING_KEYS)
    .map(([platform, key]) => [platform, normalizeStringList(platformConfigs[platform]?.settings?.[key])] as const)
    .filter(([, values]) => values.length > 0)
  return Object.fromEntries(entries)
}

function syncChannelBindingsToPlatformConfigs(
  channelBindings: Record<string, string[]>,
  platformConfigs: Record<string, AgentPlatformConfig>,
): Record<string, AgentPlatformConfig> {
  const nextConfigs = normalizePlatformConfigs(platformConfigs)
  const weixinAccountIds = getWeixinAccountIds(nextConfigs)

  for (const [platform, key] of Object.entries(CHANNEL_BINDING_SETTING_KEYS)) {
    const current = nextConfigs[platform] || {}
    const credentials = current.credentials || {}
    const settings = { ...(current.settings || {}) }
    const values = platform === 'weixin'
      ? scopeWeixinChannelValues(weixinAccountIds, normalizeStringList(channelBindings[platform]))
      : normalizeStringList(channelBindings[platform])

    if (values.length > 0) {
      settings[key] = values
    } else {
      delete settings[key]
    }

    nextConfigs[platform] = {
      credentials,
      settings,
    }
  }

  return nextConfigs
}

function deriveEffectiveChannelBindings(
  channelBindings: unknown,
  platformConfigs: Record<string, AgentPlatformConfig>,
): Record<string, string[]> {
  const explicitBindings = normalizeChannelBindings(channelBindings)
  if (Object.keys(explicitBindings).length > 0) {
    return scopeWeixinChannelBindings(explicitBindings, platformConfigs)
  }
  return scopeWeixinChannelBindings(extractChannelBindingsFromPlatformConfigs(platformConfigs), platformConfigs)
}

function isPlatformConnected(platform: string, config?: AgentPlatformConfig): boolean {
  const creds = config?.credentials || {}
  switch (platform) {
    case 'telegram':
    case 'discord':
    case 'slack':
    case 'matrix':
      return Boolean(creds.token)
    case 'weixin':
      return getWeixinAccountEntriesFromCredentials(creds).some(entry => Boolean(entry.account_id && entry.token))
    case 'feishu':
      return Boolean(creds.extra?.app_id && creds.extra?.app_secret)
    case 'dingtalk':
      return Boolean((creds.extra?.client_id || creds.extra?.app_key) && creds.extra?.client_secret)
    case 'wecom':
      return Boolean(creds.extra?.bot_id && creds.extra?.secret)
    case 'whatsapp':
      return Boolean(creds.enabled)
    default:
      return false
  }
}

async function loadChannelDirectory(): Promise<Record<string, Array<{ label: string; value: string; source: string }>>> {
  if (!existsSync(channelDirectoryPath)) return {}

  try {
    const raw = await readFile(channelDirectoryPath, 'utf-8')
    const parsed = JSON.parse(raw) as {
      platforms?: Record<string, Array<{ id?: string; name?: string }>>
    }
    const result: Record<string, Array<{ label: string; value: string; source: string }>> = {}

    for (const [platform, entries] of Object.entries(parsed.platforms || {})) {
      result[platform] = (entries || [])
        .map((entry) => {
          const value = String(entry?.id || '').trim()
          const label = String(entry?.name || value).trim()
          if (!value) return null
          return {
            label: formatChannelLabel(platform, value, label || value),
            value,
            source: 'directory',
          }
        })
        .filter(Boolean) as Array<{ label: string; value: string; source: string }>
    }

    return result
  } catch (err) {
    console.error('Failed to load channel directory:', err)
    return {}
  }
}

function getHermesWorkspacePath(id: string) {
  return resolve(hermesAgentWorkspacesDir, id)
}

function expandHomePath(pathValue: string | undefined): string {
  const raw = String(pathValue || '').trim()
  if (!raw) return ''
  if (raw === '~') return homedir()
  if (raw.startsWith('~/')) return resolve(homedir(), raw.slice(2))
  return resolve(raw)
}

function normalizeCustomProviderKey(name: string): string {
  return `custom:${String(name || '').trim().toLowerCase().replace(/\s+/g, '-')}`
}

function parseEnv(raw: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx === -1) continue
    const key = trimmed.slice(0, eqIdx).trim()
    const val = trimmed.slice(eqIdx + 1).trim()
    if (val) env[key] = val
  }
  return env
}

function setNested(obj: Record<string, any>, path: string, value: any) {
  const parts = path.split('.')
  let cur = obj
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {}
    cur = cur[parts[i]]
  }
  cur[parts[parts.length - 1]] = value
}

function getNested(obj: Record<string, any>, path: string): any {
  const parts = path.split('.')
  let cur: any = obj
  for (const part of parts) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

function deleteNested(obj: Record<string, any>, path: string) {
  const parts = path.split('.')
  let cur: any = obj
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur || typeof cur !== 'object') return
    cur = cur[parts[i]]
  }
  if (!cur || typeof cur !== 'object') return
  delete cur[parts[parts.length - 1]]
}

function flattenCredentials(values: Record<string, any>): Record<string, any> {
  const flatValues: Record<string, any> = {}
  for (const [key, val] of Object.entries(values || {})) {
    if (key === 'extra' && val && typeof val === 'object') {
      for (const [subKey, subVal] of Object.entries(val as Record<string, any>)) {
        flatValues[`extra.${subKey}`] = subVal
      }
    } else {
      flatValues[key] = val
    }
  }
  return flatValues
}

async function saveEnvValue(key: string, value: string): Promise<void> {
  let raw = ''
  try {
    raw = await readFile(hermesEnvPath, 'utf-8')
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
        if (!remove) {
          result.push(`${key}=${value}`)
        }
        found = true
      } else {
        result.push(line)
      }
      continue
    }

    const eqIdx = trimmed.indexOf('=')
    if (eqIdx !== -1 && trimmed.slice(0, eqIdx).trim() === key) {
      if (!remove) {
        result.push(`${key}=${value}`)
      }
      found = true
      continue
    }

    result.push(line)
  }

  if (!found && !remove) {
    result.push(`${key}=${value}`)
  }

  const output = result.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '') + '\n'
  await writeFile(hermesEnvPath, output, 'utf-8')
}

async function readHermesMainEnvConfigs(): Promise<Record<string, Record<string, any>>> {
  try {
    const raw = await readFile(hermesEnvPath, 'utf-8')
    const env = parseEnv(raw)
    const platforms: Record<string, Record<string, any>> = {}

    for (const [envKey, [platform, cfgPath]] of Object.entries(envPlatformMap)) {
      const val = env[envKey]
      if (val === undefined || val === '') continue

      if (!platforms[platform]) {
        platforms[platform] = {}
      }

      let finalVal: any = val
      if (cfgPath === 'enabled') {
        finalVal = val === 'true'
      }

      setNested(platforms[platform], cfgPath, finalVal)
    }

    return platforms
  } catch {
    return {}
  }
}

function buildHermesMainPlatformConfigsFromConfig(
  config: Record<string, any>,
  envPlatforms: Record<string, Record<string, any>>,
): Record<string, AgentPlatformConfig> {
  const platforms = ['telegram', 'discord', 'slack', 'whatsapp', 'matrix', 'feishu', 'dingtalk', 'weixin', 'wecom']
  const result: Record<string, AgentPlatformConfig> = {}

  for (const platform of platforms) {
    const rawSection = config[platform]
    const rawSettings = rawSection && typeof rawSection === 'object'
      ? JSON.parse(JSON.stringify(rawSection))
      : {}

    const credentials: Record<string, any> = {}
    const envValues = envPlatforms[platform] || {}

    for (const cfgPath of Object.keys(platformEnvMap[platform] || {})) {
      const envVal = getNested(envValues, cfgPath)
      const cfgVal = getNested(rawSettings, cfgPath)
      const finalVal = envVal !== undefined ? envVal : cfgVal
      if (finalVal !== undefined && finalVal !== '') {
        setNested(credentials, cfgPath, finalVal)
      }
      deleteNested(rawSettings, cfgPath)
    }

    if (platform === 'weixin') {
      const accountEntries = mergeWeixinAccountEntries(
        Array.isArray(rawSettings.accounts) ? rawSettings.accounts : [],
      )
      if (accountEntries.length > 0) {
        const existingExtra = credentials.extra && typeof credentials.extra === 'object'
          ? credentials.extra as Record<string, any>
          : {}
        credentials.extra = {
          ...existingExtra,
          accounts: accountEntries,
        }
      }
      delete rawSettings.accounts
    }

    if (Object.keys(credentials).length > 0 || Object.keys(rawSettings).length > 0) {
      const nextCredentials = platform === 'weixin'
        ? normalizeWeixinCredentials(credentials)
        : credentials
      result[platform] = {
        credentials: nextCredentials,
        settings: rawSettings,
      }
    }
  }

  return result
}

async function saveHermesMainPlatformConfig(platform: string, data: AgentPlatformConfig): Promise<Record<string, AgentPlatformConfig>> {
  const configRaw = existsSync(hermesConfigPath) ? await readFile(hermesConfigPath, 'utf-8') : ''
  const config = (YAML.load(configRaw) as Record<string, any>) || {}

  const currentSection = config[platform] && typeof config[platform] === 'object'
    ? JSON.parse(JSON.stringify(config[platform]))
    : {}
  const nextSettings = data.settings && typeof data.settings === 'object'
    ? JSON.parse(JSON.stringify(data.settings))
    : {}

  config[platform] = {
    ...currentSection,
    ...nextSettings,
  }

  const normalizedCredentials = platform === 'weixin'
    ? normalizeWeixinCredentials(data.credentials && typeof data.credentials === 'object' ? data.credentials : {})
    : (data.credentials && typeof data.credentials === 'object' ? data.credentials : {})

  if (platform === 'weixin') {
    const accountEntries = getWeixinAccountEntriesFromCredentials(normalizedCredentials)
    if (accountEntries.length > 0) {
      config[platform].accounts = accountEntries
    } else {
      delete config[platform].accounts
    }
  }

  for (const cfgPath of Object.keys(platformEnvMap[platform] || {})) {
    deleteNested(config[platform], cfgPath)
  }

  if (Object.keys(config[platform]).length === 0) {
    delete config[platform]
  }

  if (Object.keys(normalizedCredentials).length > 0) {
    const flatCredentials = flattenCredentials(normalizedCredentials)
    const envMap = platformEnvMap[platform] || {}

    for (const [cfgPath, envKey] of Object.entries(envMap)) {
      const rawVal = flatCredentials[cfgPath]
      const finalVal = rawVal === undefined || rawVal === null ? '' : String(rawVal)
      await saveEnvValue(envKey, finalVal)
    }
  }

  const yamlStr = YAML.dump(config, {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  })
  await writeFile(hermesConfigPath, yamlStr, 'utf-8')
  if (GLOBAL_PLATFORM_SECTIONS.has(platform)) {
    await restartGateway()
  }

  const envPlatforms = await readHermesMainEnvConfigs()
  return buildHermesMainPlatformConfigsFromConfig(config, envPlatforms)
}

async function safeExists(pathValue: string): Promise<boolean> {
  if (!pathValue) return false
  try {
    await stat(pathValue)
    return true
  } catch {
    return false
  }
}

async function readPreview(pathValue: string, maxChars = 1200): Promise<string | undefined> {
  try {
    const raw = await readFile(pathValue, 'utf-8')
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars)}...` : trimmed
  } catch {
    return undefined
  }
}

async function readTextFile(pathValue: string): Promise<string> {
  try {
    return await readFile(pathValue, 'utf-8')
  } catch {
    return ''
  }
}

async function resolveProviderDisplayName(provider: string | undefined): Promise<string> {
  const normalizedProvider = String(provider || '').trim()
  if (!normalizedProvider) return ''

  try {
    const raw = await readTextFile(hermesConfigPath)
    const parsed = (YAML.load(raw) as Record<string, any>) || {}

    const customProviders = Array.isArray(parsed.custom_providers) ? parsed.custom_providers : []
    for (const entry of customProviders) {
      if (!entry || typeof entry !== 'object') continue
      const providerKey = String(entry.provider_key || '').trim()
      const name = String(entry.name || '').trim()
      if (!name) continue
      if (providerKey === normalizedProvider || normalizeCustomProviderKey(name) === normalizedProvider) {
        return name
      }
    }

    const providers = parsed.providers
    if (providers && typeof providers === 'object') {
      for (const [key, entry] of Object.entries(providers as Record<string, any>)) {
        if (!entry || typeof entry !== 'object') continue
        const name = String(entry.name || key || '').trim()
        if (!name) continue
        if (
          key === normalizedProvider
          || normalizeCustomProviderKey(key) === normalizedProvider
          || normalizeCustomProviderKey(name) === normalizedProvider
        ) {
          return name
        }
      }
    }
  } catch {
    // fall through to preset/raw provider display
  }

  const preset = PROVIDER_PRESETS.find(item => item.value === normalizedProvider)
  return preset?.label || normalizedProvider
}

async function formatAgentModelSummary(agent: Pick<AgentConfig, 'model' | 'provider'>): Promise<string> {
  const model = String(agent.model || '').trim()
  const provider = await resolveProviderDisplayName(agent.provider)
  if (model && provider) return `${model} (${provider})`
  return model || provider || '未配置'
}

async function syncAgentSoulModelHint(agent: Pick<AgentConfig, 'id' | 'workspace' | 'model' | 'provider'>): Promise<void> {
  const workspacePath = expandHomePath(agent.workspace)
  if (!workspacePath) return

  const soulPath = join(workspacePath, 'SOUL.md')
  if (!(await safeExists(soulPath))) return

  const raw = await readTextFile(soulPath)
  if (!raw) return

  const modelSummary = await formatAgentModelSummary(agent)
  const next = raw.replace(
    /^(\s*(?:-\s*)?\*\*模型：\*\*\s*).+$/m,
    `$1${modelSummary}`,
  )

  if (next === raw) return
  await writeFile(soulPath, next, 'utf-8')
}

async function readMtime(pathValue: string): Promise<number | null> {
  try {
    const fileStat = await stat(pathValue)
    return fileStat.mtimeMs
  } catch {
    return null
  }
}

async function listDirectoryEntries(pathValue: string, depth = 2, basePath = pathValue): Promise<string[]> {
  if (!(await safeExists(pathValue)) || depth < 0) return []
  try {
    const entries = await readdir(pathValue, { withFileTypes: true })
    const results: string[] = []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const fullPath = join(pathValue, entry.name)
      const relativePath = fullPath.replace(`${basePath}/`, '')
      results.push(relativePath)
      if (entry.isDirectory() && depth > 0) {
        const nested = await listDirectoryEntries(fullPath, depth - 1, basePath)
        results.push(...nested)
      }
    }
    return results.sort()
  } catch {
    return []
  }
}

async function listSkillBindings(pathValue: string, depth = 3, basePath = pathValue): Promise<string[]> {
  if (!(await safeExists(pathValue)) || depth < 0) return []
  try {
    const entries = await readdir(pathValue, { withFileTypes: true })
    const results = new Set<string>()
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const fullPath = join(pathValue, entry.name)
      if (entry.isDirectory()) {
        const nested = await listSkillBindings(fullPath, depth - 1, basePath)
        nested.forEach(item => results.add(item))
        continue
      }
      if (entry.isFile() && entry.name === 'SKILL.md') {
        const relativeDir = dirname(fullPath).replace(`${basePath}/`, '')
        if (relativeDir && relativeDir !== '.') {
          results.add(relativeDir)
        }
      }
    }
    return Array.from(results).sort()
  } catch {
    return []
  }
}

async function buildResource(
  key: string,
  label: string,
  type: 'file' | 'directory',
  pathValue: string,
): Promise<AgentResource> {
  const exists = await safeExists(pathValue)
  if (!exists) {
    return { key, label, type, path: pathValue, exists: false }
  }

  if (type === 'file') {
    return {
      key,
      label,
      type,
      path: pathValue,
      exists,
      preview: await readPreview(pathValue),
    }
  }

  const items = await listDirectoryEntries(pathValue, 2)
  return {
    key,
    label,
    type,
    path: pathValue,
    exists,
    item_count: items.length,
    items: items.slice(0, 20),
  }
}

function inferProfileSource(workspacePath: string): 'openclaw' | 'hermes' | 'custom' {
  if (workspacePath.includes('/.openclaw')) return 'openclaw'
  if (workspacePath.includes('/.hermes')) return 'hermes'
  return 'custom'
}

async function buildAgentProfile(agent: Partial<AgentConfig>, id: string): Promise<AgentProfile> {
  const workspacePath = expandHomePath(agent.workspace)
  const source = inferProfileSource(workspacePath)
  const sourceRoot = workspacePath.endsWith('/workspace') ? dirname(workspacePath) : dirname(workspacePath || getAgentPath(id))
  const importedSourceRoot = join(workspacePath, '.agent-source')

  const resources = await Promise.all([
    buildResource('workspace', 'Workspace', 'directory', workspacePath),
    buildResource('workspace_soul', 'Workspace SOUL', 'file', join(workspacePath, 'SOUL.md')),
    buildResource('workspace_identity', 'Workspace IDENTITY', 'file', join(workspacePath, 'IDENTITY.md')),
    buildResource('workspace_agents', 'Workspace AGENTS', 'file', join(workspacePath, 'AGENTS.md')),
    buildResource('workspace_memory_file', 'Workspace MEMORY', 'file', join(workspacePath, 'MEMORY.md')),
    buildResource('workspace_memory_dir', 'Workspace Memory Directory', 'directory', join(workspacePath, 'memory')),
    buildResource('workspace_skills_dir', 'Workspace Skills Directory', 'directory', join(workspacePath, 'skills')),
    buildResource('imported_source_root', 'Imported Source Snapshot', 'directory', importedSourceRoot),
    buildResource('imported_source_soul', 'Imported Source SOUL', 'file', join(importedSourceRoot, 'SOUL.md')),
    buildResource('imported_source_agents', 'Imported Source AGENTS', 'file', join(importedSourceRoot, 'AGENTS.md')),
    buildResource('global_hermes_soul', 'Global Hermes SOUL', 'file', join(hermesHome, 'SOUL.md')),
    buildResource('global_hermes_memory', 'Global Hermes MEMORY', 'file', join(hermesHome, 'memories', 'MEMORY.md')),
    buildResource('global_hermes_skills', 'Global Hermes Skills', 'directory', join(hermesHome, 'skills')),
  ])

  const memoryPaths = resources
    .filter(resource => resource.exists && resource.key.includes('memory'))
    .map(resource => resource.path)

  const workspaceSkills = await listSkillBindings(join(workspacePath, 'skills'))
  const globalHermesSkills = await listSkillBindings(join(hermesHome, 'skills'))
  const skillBindings = Array.from(new Set([
    ...(Array.isArray(agent.skills) ? agent.skills : []),
    ...workspaceSkills,
    ...globalHermesSkills,
  ])).filter(Boolean)

  return {
    source,
    workspace_path: workspacePath,
    source_root: await safeExists(importedSourceRoot) ? importedSourceRoot : sourceRoot,
    memory_paths: memoryPaths,
    skill_bindings: skillBindings,
    tools: Array.isArray(agent.tools) ? agent.tools : [],
    resources: resources.filter(resource => resource.exists),
  }
}

async function migrateOpenClawAgentWorkspace(id: string, parsed: Partial<AgentConfig>): Promise<Partial<AgentConfig>> {
  const currentWorkspace = expandHomePath(parsed.workspace)
  if (!currentWorkspace.includes('/.openclaw/agents/')) {
    return parsed
  }

  const nextWorkspace = getHermesWorkspacePath(id)
  const sourceRoot = currentWorkspace.endsWith('/workspace') ? dirname(currentWorkspace) : dirname(currentWorkspace)
  const sourceAgentDir = join(sourceRoot, 'agent')

  await ensureAgentsDir()

  if (!(await safeExists(nextWorkspace))) {
    await cp(currentWorkspace, nextWorkspace, { recursive: true, force: false })
  }

  const importedSourceDir = join(nextWorkspace, '.agent-source')
  if (await safeExists(sourceAgentDir) && !(await safeExists(importedSourceDir))) {
    await cp(sourceAgentDir, importedSourceDir, { recursive: true, force: false })
  }

  return {
    ...parsed,
    workspace: nextWorkspace,
    category: 'Hermes 导入',
    config: {
      ...(parsed.config || {}),
      imported_from: 'openclaw',
      imported_workspace: currentWorkspace,
      managed_by: 'hermes',
    },
  }
}

function inferAgentCategory(parsed: Partial<AgentConfig>, id: string): string {
  const explicit = String(parsed.category || '').trim()
  const config = (parsed.config || {}) as Record<string, any>
  const managedBy = String(config.managed_by || '').trim()
  const importedFrom = String(config.imported_from || '').trim()

  if (managedBy === 'hermes' && importedFrom === 'openclaw') return 'Hermes 导入'
  if (explicit && explicit !== 'Hermes') return explicit
  if (explicit === 'Hermes') return 'Hermes 原生'

  const workspace = String(parsed.workspace || '').trim()
  if (workspace.includes('/.openclaw/agents/')) return 'OpenClaw'
  if (workspace.includes('/.hermes/agent-workspaces/')) return 'Hermes 导入'
  if (workspace.includes('/.hermes/')) return 'Hermes 原生'
  if (id.startsWith('hc-') || id.startsWith('hc')) return '自定义 Agent'
  return '未分类'
}

async function loadAgent(id: string): Promise<AgentConfig | null> {
  if (id === HERMES_MAIN_AGENT_ID) {
    return buildHermesMainAgent()
  }

  const path = getAgentPath(id)
  if (!existsSync(path)) return null
  const raw = await readFile(path, 'utf-8')
  let parsed = (YAML.load(raw) as Partial<AgentConfig>) || null
  if (!parsed) return null
  const migrated = await migrateOpenClawAgentWorkspace(id, parsed)
  const migratedPlatformConfigs = normalizePlatformConfigs(migrated.platform_configs)
  const migratedChannelBindings = deriveEffectiveChannelBindings(migrated.channel_bindings, migratedPlatformConfigs)
  const syncedMigratedPlatformConfigs = syncChannelBindingsToPlatformConfigs(migratedChannelBindings, migratedPlatformConfigs)
  const shouldPersistMigration = migrated.workspace !== parsed.workspace
    || JSON.stringify(migrated.config || {}) !== JSON.stringify(parsed.config || {})
    || migrated.category !== parsed.category
    || JSON.stringify(normalizeChannelBindings(migrated.channel_bindings)) !== JSON.stringify(migratedChannelBindings)
    || JSON.stringify(migratedPlatformConfigs) !== JSON.stringify(syncedMigratedPlatformConfigs)
  parsed = migrated

  if (shouldPersistMigration) {
    const persistedAgent: AgentConfig = {
      id,
      name: parsed.name || id,
      description: parsed.description || '',
      category: inferAgentCategory(parsed, id),
      emoji: parsed.emoji || '',
      system: parsed.system || '',
      workspace: parsed.workspace || '',
      model: parsed.model || '',
      provider: parsed.provider || '',
      skills: Array.isArray(parsed.skills) ? parsed.skills : [],
      tools: Array.isArray(parsed.tools) ? parsed.tools : [],
      channel_bindings: migratedChannelBindings,
      platform_configs: syncedMigratedPlatformConfigs,
      enabled: parsed.enabled !== false,
      status: parsed.status || 'stopped',
      created_at: parsed.created_at,
      updated_at: parsed.updated_at,
      config: parsed.config || {},
    }
    await saveAgent(persistedAgent)
  }

  const normalizedPlatformConfigs = normalizePlatformConfigs(parsed.platform_configs)
  const effectiveChannelBindings = deriveEffectiveChannelBindings(parsed.channel_bindings, normalizedPlatformConfigs)

  return {
    id,
    name: parsed.name || id,
    description: parsed.description || '',
    category: inferAgentCategory(parsed, id),
    emoji: parsed.emoji || '',
    system: parsed.system || '',
    workspace: parsed.workspace || '',
    model: parsed.model || '',
    provider: parsed.provider || '',
    skills: Array.isArray(parsed.skills) ? parsed.skills : [],
    tools: Array.isArray(parsed.tools) ? parsed.tools : [],
    channel_bindings: effectiveChannelBindings,
    enabled: parsed.enabled !== false,
    status: parsed.status || 'stopped',
    created_at: parsed.created_at,
    updated_at: parsed.updated_at,
    config: parsed.config || {},
    platform_configs: syncChannelBindingsToPlatformConfigs(effectiveChannelBindings, normalizedPlatformConfigs),
    profile: await buildAgentProfile(parsed, id),
  }
}

async function buildHermesMainAgent(): Promise<AgentConfig | null> {
  if (!existsSync(hermesConfigPath)) return null
  const raw = await readFile(hermesConfigPath, 'utf-8')
  const parsed = (YAML.load(raw) as Record<string, any>) || {}
  const envPlatforms = await readHermesMainEnvConfigs()
  const personalityKey = String(parsed.display?.personality || '').trim()
  const personalities = parsed.agent?.personalities || {}
  const personalityPrompt = String(personalities[personalityKey] || '').trim()
  const primaryModel = String(parsed.model?.default || '').trim()
  const primaryProvider = String(parsed.model?.provider || '').trim()
  const terminalCwd = String(parsed.terminal?.cwd || '').trim()
  const workspace = terminalCwd && terminalCwd !== '.'
    ? expandHomePath(terminalCwd)
    : hermesHome

  const agent: Partial<AgentConfig> = {
    id: HERMES_MAIN_AGENT_ID,
    name: 'Hermes Main',
    description: 'Hermes 全局主 Agent（来自 config.yaml）',
    category: 'Hermes 原生',
    system: personalityPrompt,
    workspace,
    model: primaryModel,
    provider: primaryProvider,
    skills: [],
    tools: Array.isArray(parsed.delegation?.default_toolsets) ? parsed.delegation.default_toolsets : [],
    channel_bindings: normalizeChannelBindings(parsed.agent?.channel_bindings),
    platform_configs: buildHermesMainPlatformConfigsFromConfig(parsed, envPlatforms),
    enabled: true,
    status: 'running',
    config: {
      managed_by: 'hermes',
      managed_scope: 'global',
      personality: personalityKey,
    },
  }

  return {
    id: HERMES_MAIN_AGENT_ID,
    name: agent.name || HERMES_MAIN_AGENT_ID,
    description: agent.description || '',
    category: 'Hermes 原生',
    emoji: '🧠',
    system: agent.system || '',
    workspace: agent.workspace || hermesHome,
    model: agent.model || '',
    provider: agent.provider || '',
    skills: [],
    tools: agent.tools || [],
    platform_configs: agent.platform_configs || {},
    enabled: true,
    status: 'running',
    created_at: undefined,
    updated_at: undefined,
    config: agent.config || {},
    profile: await buildAgentProfile(agent, HERMES_MAIN_AGENT_ID),
    readOnly: true,
  }
}

function platformLabel(platform: string): string {
  const mapping: Record<string, string> = {
    telegram: 'Telegram',
    discord: 'Discord',
    slack: 'Slack',
    whatsapp: 'WhatsApp',
    matrix: 'Matrix',
    feishu: 'Feishu',
    dingtalk: 'DingTalk',
    weixin: 'Weixin',
    wecom: 'WeCom',
  }
  return mapping[platform] || platform
}

function collectChannelCandidatesFromSettings(platform: string, section: Record<string, any>): Array<{ value: string; source: string }> {
  const mappings: Record<string, string[]> = {
    telegram: ['free_response_chats'],
    discord: ['allowed_channels', 'free_response_channels', 'ignored_channels', 'no_thread_channels'],
    slack: ['free_response_channels'],
    whatsapp: ['free_response_chats'],
    matrix: ['free_response_rooms'],
    feishu: ['free_response_chats'],
    dingtalk: ['free_response_chats'],
    weixin: ['free_response_chats'],
    wecom: ['free_response_chats'],
  }

  const keys = mappings[platform] || []
  const results: Array<{ value: string; source: string }> = []
  for (const key of keys) {
    for (const entry of normalizeStringList(section?.[key])) {
      results.push({ value: entry, source: key })
    }
  }
  return results
}

function collectChannelBindingValuesForPlatform(
  platform: string,
  platformConfigs: Record<string, AgentPlatformConfig>,
): string[] {
  const settings = platformConfigs[platform]?.settings || {}
  const weixinAccountIds = platform === 'weixin' ? getWeixinAccountIds(platformConfigs) : []
  const values = collectChannelCandidatesFromSettings(platform, settings).map(candidate => candidate.value)

  if (platform === 'weixin') {
    return scopeWeixinChannelValues(weixinAccountIds, values)
  }

  return Array.from(new Set(values.filter(Boolean)))
}

function buildChannelGroupsFromPlatformConfigs(platformConfigs: Record<string, AgentPlatformConfig>): ChannelOptionGroup[] {
  const platforms = ['telegram', 'discord', 'slack', 'whatsapp', 'matrix', 'feishu', 'dingtalk', 'weixin', 'wecom']

  return platforms.map((platform) => {
    const channels = collectChannelBindingValuesForPlatform(platform, platformConfigs)
      .map((value) => ({
        label: formatChannelLabel(platform, value),
        value,
        source: CHANNEL_BINDING_SETTING_KEYS[platform] || 'settings',
      }))

    return {
      platform,
      label: platformLabel(platform),
      channels,
    } satisfies ChannelOptionGroup
  }).filter(group => group.channels.length > 0)
}

async function buildChannelGroupsForAgent(agent: AgentConfig): Promise<ChannelOptionGroup[]> {
  const settingsGroups = buildChannelGroupsFromPlatformConfigs(agent.platform_configs || {})
  const settingsMap = new Map(settingsGroups.map(group => [group.platform, group]))
  const directory = await loadChannelDirectory()
  const platforms = ['telegram', 'discord', 'slack', 'whatsapp', 'matrix', 'feishu', 'dingtalk', 'weixin', 'wecom']

  return platforms.map((platform) => {
    const seen = new Set<string>()
    const weixinAccountIds = platform === 'weixin'
      ? getWeixinAccountIds(agent.platform_configs || {})
      : []
    const merged = [
      ...((settingsMap.get(platform)?.channels || []).map(channel => ({ ...channel }))),
      ...(isPlatformConnected(platform, agent.platform_configs?.[platform])
        ? (directory[platform] || []).flatMap((channel) => {
          if (platform !== 'weixin') {
            return [{
              ...channel,
              value: channel.value,
              label: formatChannelLabel(platform, channel.value, channel.label),
            }]
          }

          return expandWeixinChannelValuesForAccounts(weixinAccountIds, channel.value).map((value) => ({
            ...channel,
            value,
            label: formatChannelLabel(platform, value, channel.label),
          }))
        })
        : []),
    ].filter((channel) => {
      if (!channel.value || seen.has(channel.value)) return false
      seen.add(channel.value)
      return true
    })

    return {
      platform,
      label: platformLabel(platform),
      channels: merged,
    } satisfies ChannelOptionGroup
  }).filter(group => group.channels.length > 0)
}

function isPathInside(parentPath: string, childPath: string): boolean {
  const normalizedParent = resolve(parentPath)
  const normalizedChild = resolve(childPath)
  return normalizedChild === normalizedParent || normalizedChild.startsWith(`${normalizedParent}/`)
}

function getAgentSectionPath(agent: AgentConfig, sectionKey: AgentEditorSection['key']): string | null {
  const workspacePath = expandHomePath(agent.workspace)
  if (!workspacePath) return null

  switch (sectionKey) {
    case 'soul':
      return join(workspacePath, 'SOUL.md')
    case 'identity':
      return join(workspacePath, 'IDENTITY.md')
    case 'agents':
      return join(workspacePath, 'AGENTS.md')
    case 'memory':
      return join(workspacePath, 'MEMORY.md')
    default:
      return null
  }
}

async function buildAgentEditorSections(agent: AgentConfig): Promise<AgentEditorSection[]> {
  const sectionDefs: Array<Pick<AgentEditorSection, 'key' | 'label'>> = [
    { key: 'system', label: 'System Prompt' },
    { key: 'soul', label: 'SOUL.md' },
    { key: 'identity', label: 'IDENTITY.md' },
    { key: 'agents', label: 'AGENTS.md' },
    { key: 'memory', label: 'MEMORY.md' },
  ]

  const sections = await Promise.all(sectionDefs.map(async (sectionDef) => {
    if (sectionDef.key === 'system') {
      return {
        key: sectionDef.key,
        label: sectionDef.label,
        content: String(agent.system || ''),
        editable: true,
        mtime: agent.updated_at || null,
      } satisfies AgentEditorSection
    }

    const pathValue = getAgentSectionPath(agent, sectionDef.key)
    if (!pathValue) {
      return {
        key: sectionDef.key,
        label: sectionDef.label,
        content: '',
        editable: false,
        mtime: null,
      } satisfies AgentEditorSection
    }

    return {
      key: sectionDef.key,
      label: sectionDef.label,
      path: pathValue,
      content: await readTextFile(pathValue),
      editable: isPathInside(expandHomePath(agent.workspace), pathValue) || isPathInside(hermesHome, pathValue),
      mtime: await readMtime(pathValue),
    } satisfies AgentEditorSection
  }))

  return sections
}

async function persistHermesMainSystem(content: string): Promise<void> {
  const raw = existsSync(hermesConfigPath) ? await readFile(hermesConfigPath, 'utf-8') : ''
  const parsed = (YAML.load(raw) as Record<string, any>) || {}
  const currentPersonality = String(parsed.display?.personality || '').trim() || 'default'

  parsed.display = parsed.display || {}
  parsed.display.personality = currentPersonality
  parsed.agent = parsed.agent || {}
  parsed.agent.personalities = parsed.agent.personalities || {}
  parsed.agent.personalities[currentPersonality] = content

  const nextYaml = YAML.dump(parsed, {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  })
  await writeFile(hermesConfigPath, nextYaml, 'utf-8')
}

async function loadAllAgents(): Promise<AgentConfig[]> {
  await ensureAgentsDir()
  const { readdir } = await import('fs/promises')
  const files = await readdir(agentsDir)
  const agents: AgentConfig[] = []
  for (const file of files) {
    if (!file.endsWith('.yaml')) continue
    const id = file.replace('.yaml', '')
    const agent = await loadAgent(id)
    if (agent) agents.push(agent)
  }
  const hermesMainAgent = await buildHermesMainAgent()
  if (hermesMainAgent) {
    agents.push(hermesMainAgent)
  }
  return agents.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
}

async function saveAgent(agent: AgentConfig): Promise<void> {
  const { profile, ...persistedAgent } = agent
  const sanitizedYaml = YAML.dump(persistedAgent, {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  })
  await writeFile(getAgentPath(agent.id), sanitizedYaml, 'utf-8')
  await syncAgentSoulModelHint(agent)
}

function generateId(): string {
  return `agent_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

function shouldHotReloadAgent(existing: AgentConfig, updated: AgentConfig): boolean {
  if (existing.status !== 'running') return false

  return (
    String(existing.model || '') !== String(updated.model || '')
    || String(existing.provider || '') !== String(updated.provider || '')
    || String(existing.system || '') !== String(updated.system || '')
    || String(existing.workspace || '') !== String(updated.workspace || '')
    || JSON.stringify(existing.skills || []) !== JSON.stringify(updated.skills || [])
    || JSON.stringify(existing.tools || []) !== JSON.stringify(updated.tools || [])
    || JSON.stringify(existing.config || {}) !== JSON.stringify(updated.config || {})
  )
}

async function scheduleAgentHotReload(agent: AgentConfig): Promise<AgentConfig> {
  const reloadingAgent: AgentConfig = {
    ...agent,
    status: 'starting',
    updated_at: Date.now(),
  }

  await saveAgent(reloadingAgent)

  setTimeout(async () => {
    try {
      const freshAgent = await loadAgent(agent.id)
      if (!freshAgent) return

      freshAgent.status = 'running'
      freshAgent.updated_at = Date.now()
      await saveAgent(freshAgent)
    } catch (err) {
      console.error(`Failed to complete hot reload for agent ${agent.id}:`, err)
    }
  }, 800)

  return reloadingAgent
}

async function tailFile(filePath: string, lines: number): Promise<{ logs: string; truncated: boolean; total_lines: number }> {
  const raw = await readFile(filePath, 'utf-8')
  const allLines = raw.split('\n')
  const totalLines = allLines.length
  const sliced = allLines.slice(-lines)
  return {
    logs: sliced.join('\n').trim(),
    truncated: totalLines > lines,
    total_lines: totalLines,
  }
}

export const agentsRoutes = new Router()

// GET /api/agents — list all agents
agentsRoutes.get('/api/agents', async (ctx) => {
  try {
    const agents = await loadAllAgents()
    ctx.body = { agents }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// GET /api/agents/channel-options — known channels from agent-specific platform config
agentsRoutes.get('/api/agents/channel-options', async (ctx) => {
  try {
    const agentId = String(ctx.query.agentId || '').trim()
    if (agentId) {
      const agent = await loadAgent(agentId)
      if (!agent) {
        ctx.status = 404
        ctx.body = { error: 'Agent not found' }
        return
      }
      ctx.body = {
        groups: await buildChannelGroupsForAgent(agent),
      }
      return
    }

    ctx.body = { groups: [] }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// GET /api/agents/:id — get single agent
agentsRoutes.get('/api/agents/:id', async (ctx) => {
  const { id } = ctx.params
  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }
  ctx.body = agent
})

// GET /api/agents/:id/editor-sections — get editable detail sections
agentsRoutes.get('/api/agents/:id/editor-sections', async (ctx) => {
  const { id } = ctx.params
  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  ctx.body = {
    sections: await buildAgentEditorSections(agent),
  }
})

// PUT /api/agents/:id/editor-sections/:sectionKey — update editable detail section
agentsRoutes.put('/api/agents/:id/editor-sections/:sectionKey', async (ctx) => {
  const { id, sectionKey } = ctx.params as { id: string; sectionKey: AgentEditorSection['key'] }
  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  if (!['system', 'soul', 'identity', 'agents', 'memory'].includes(sectionKey)) {
    ctx.status = 400
    ctx.body = { error: 'Unsupported section' }
    return
  }

  const body = ctx.request.body as Record<string, any>
  const content = String(body.content || '')

  if (sectionKey === 'system') {
    if (id === HERMES_MAIN_AGENT_ID) {
      await persistHermesMainSystem(content)
    } else {
      agent.system = content
      agent.updated_at = Date.now()
      await saveAgent(agent)
    }
  } else {
    const pathValue = getAgentSectionPath(agent, sectionKey)
    const workspacePath = expandHomePath(agent.workspace)

    if (!pathValue || !isPathInside(workspacePath, pathValue)) {
      ctx.status = 400
      ctx.body = { error: 'This section cannot be edited' }
      return
    }

    await mkdir(dirname(pathValue), { recursive: true })
    await writeFile(pathValue, content, 'utf-8')

    if (id !== HERMES_MAIN_AGENT_ID) {
      agent.updated_at = Date.now()
      await saveAgent(agent)
    }
  }

  const freshAgent = await loadAgent(id)
  if (!freshAgent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  const updatedSection = (await buildAgentEditorSections(freshAgent)).find(section => section.key === sectionKey)
  ctx.body = {
    section: updatedSection,
    agent: freshAgent,
  }
})

// GET /api/agents/:id/platform-configs — get agent-specific platform configs
agentsRoutes.get('/api/agents/:id/platform-configs', async (ctx) => {
  const { id } = ctx.params
  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  ctx.body = {
    platform_configs: agent.platform_configs || {},
  }
})

// PUT /api/agents/:id/platform-configs/:platform — update one agent platform config
agentsRoutes.put('/api/agents/:id/platform-configs/:platform', async (ctx) => {
  const { id, platform } = ctx.params as { id: string; platform: string }
  if (id === HERMES_MAIN_AGENT_ID) {
    const body = ctx.request.body as Record<string, any>
    const platformConfigs = await saveHermesMainPlatformConfig(platform, {
      credentials: body.credentials && typeof body.credentials === 'object' ? body.credentials : {},
      settings: body.settings && typeof body.settings === 'object' ? body.settings : {},
    })

    ctx.body = {
      platform_configs: platformConfigs,
      platform_config: platformConfigs[platform] || { credentials: {}, settings: {} },
    }
    return
  }

  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  const body = ctx.request.body as Record<string, any>
  const nextConfigs = normalizePlatformConfigs({
    ...(agent.platform_configs || {}),
    [platform]: {
      credentials: body.credentials && typeof body.credentials === 'object'
        ? body.credentials
        : ((agent.platform_configs || {})[platform]?.credentials || {}),
      settings: body.settings && typeof body.settings === 'object'
        ? body.settings
        : ((agent.platform_configs || {})[platform]?.settings || {}),
    },
  })

  agent.platform_configs = nextConfigs
  if (platform in CHANNEL_BINDING_SETTING_KEYS) {
    const nextChannelBindings = scopeWeixinChannelBindings({
      ...(agent.channel_bindings || {}),
      [platform]: collectChannelBindingValuesForPlatform(platform, nextConfigs),
    }, nextConfigs)

    if (!nextChannelBindings[platform]?.length) {
      delete nextChannelBindings[platform]
    }
    agent.channel_bindings = nextChannelBindings
  }
  agent.updated_at = Date.now()
  await saveAgent(agent)
  if (platform === 'weixin') {
    await restartGateway()
  }

  const freshAgent = await loadAgent(id)
  ctx.body = {
    platform_configs: freshAgent?.platform_configs || {},
    platform_config: freshAgent?.platform_configs?.[platform] || { credentials: {}, settings: {} },
  }
})

// PUT /api/agents/:id/channel-bindings — update per-agent channel bindings
agentsRoutes.put('/api/agents/:id/channel-bindings', async (ctx) => {
  const { id } = ctx.params
  if (id === HERMES_MAIN_AGENT_ID) {
    ctx.status = 400
    ctx.body = { error: 'Hermes main agent channel bindings are managed separately' }
    return
  }

  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  const body = ctx.request.body as Record<string, any>
  const nextChannelBindings = scopeWeixinChannelBindings(
    normalizeChannelBindings(body.channel_bindings),
    agent.platform_configs || {},
  )
  agent.channel_bindings = nextChannelBindings
  agent.platform_configs = syncChannelBindingsToPlatformConfigs(nextChannelBindings, agent.platform_configs || {})
  agent.updated_at = Date.now()
  await saveAgent(agent)

  const freshAgent = await loadAgent(id)
  ctx.body = freshAgent
})

// POST /api/agents — create agent
agentsRoutes.post('/api/agents', async (ctx) => {
  const body = ctx.request.body as Record<string, any>
  const { name, description, category, model, provider, skills, enabled, config, channel_bindings, platform_configs } = body

  const normalizedName = String(name || '').trim()
  if (!normalizedName) {
    ctx.status = 400
    ctx.body = { error: 'Name is required' }
    return
  }

  const existingAgents = await loadAllAgents()
  if (existingAgents.some(agent => agent.name.trim().toLowerCase() === normalizedName.toLowerCase())) {
    ctx.status = 400
    ctx.body = { error: 'An agent with this name already exists' }
    return
  }

  const now = Date.now()
  const normalizedPlatformConfigs = normalizePlatformConfigs(platform_configs)
  const effectiveChannelBindings = deriveEffectiveChannelBindings(channel_bindings, normalizedPlatformConfigs)
  const agent: AgentConfig = {
    id: generateId(),
    name: normalizedName,
    description: description || '',
    category: String(category || '').trim() || '未分类',
    model: model || '',
    provider: provider || '',
    skills: skills || [],
    channel_bindings: effectiveChannelBindings,
    platform_configs: syncChannelBindingsToPlatformConfigs(effectiveChannelBindings, normalizedPlatformConfigs),
    enabled: enabled !== false,
    status: 'stopped',
    created_at: now,
    updated_at: now,
    config: config || {},
  }

  await ensureAgentsDir()
  await saveAgent(agent)
  ctx.body = agent
})

// PUT /api/agents/:id — update agent
agentsRoutes.put('/api/agents/:id', async (ctx) => {
  const { id } = ctx.params
  if (id === HERMES_MAIN_AGENT_ID) {
    ctx.status = 400
    ctx.body = { error: 'Hermes main agent is managed by config.yaml' }
    return
  }
  const existing = await loadAgent(id)
  if (!existing) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  const body = ctx.request.body as Record<string, any>
  const { name, description, category, model, provider, skills, enabled, config, channel_bindings, platform_configs } = body
  const normalizedName = name !== undefined ? String(name || '').trim() : existing.name

  if (!normalizedName) {
    ctx.status = 400
    ctx.body = { error: 'Name is required' }
    return
  }

  const existingAgents = await loadAllAgents()
  if (existingAgents.some(agent => agent.id !== id && agent.name.trim().toLowerCase() === normalizedName.toLowerCase())) {
    ctx.status = 400
    ctx.body = { error: 'An agent with this name already exists' }
    return
  }

  const basePlatformConfigs = platform_configs !== undefined
    ? normalizePlatformConfigs(platform_configs)
    : (existing.platform_configs || {})
  const nextChannelBindings = channel_bindings !== undefined
    ? normalizeChannelBindings(channel_bindings)
    : deriveEffectiveChannelBindings(existing.channel_bindings, basePlatformConfigs)
  const updated: AgentConfig = {
    ...existing,
    name: normalizedName,
    description: description !== undefined ? description : existing.description,
    category: category !== undefined ? String(category || '').trim() || '未分类' : existing.category,
    model: model !== undefined ? model : existing.model,
    provider: provider !== undefined ? provider : existing.provider,
    skills: skills !== undefined ? skills : existing.skills,
    channel_bindings: nextChannelBindings,
    enabled: enabled !== undefined ? enabled : existing.enabled,
    config: config !== undefined ? { ...existing.config, ...config } : existing.config,
    platform_configs: syncChannelBindingsToPlatformConfigs(nextChannelBindings, basePlatformConfigs),
    updated_at: Date.now(),
  }

  if (shouldHotReloadAgent(existing, updated)) {
    const reloadingAgent = await scheduleAgentHotReload(updated)
    ctx.body = reloadingAgent
    return
  }

  await saveAgent(updated)
  ctx.body = updated
})

// DELETE /api/agents/:id — delete agent
agentsRoutes.delete('/api/agents/:id', async (ctx) => {
  const { id } = ctx.params
  if (id === HERMES_MAIN_AGENT_ID) {
    ctx.status = 400
    ctx.body = { error: 'Hermes main agent cannot be deleted' }
    return
  }
  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  const { unlink } = await import('fs/promises')
  await unlink(getAgentPath(id))
  ctx.body = { success: true }
})

// POST /api/agents/:id/start — start agent
agentsRoutes.post('/api/agents/:id/start', async (ctx) => {
  const { id } = ctx.params
  if (id === HERMES_MAIN_AGENT_ID) {
    ctx.status = 400
    ctx.body = { error: 'Hermes main agent is always managed by the Hermes service' }
    return
  }
  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  agent.status = 'running'
  agent.updated_at = Date.now()
  await saveAgent(agent)
  ctx.body = { success: true, status: 'running' }
})

// POST /api/agents/:id/stop — stop agent
agentsRoutes.post('/api/agents/:id/stop', async (ctx) => {
  const { id } = ctx.params
  if (id === HERMES_MAIN_AGENT_ID) {
    ctx.status = 400
    ctx.body = { error: 'Hermes main agent is always managed by the Hermes service' }
    return
  }
  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  agent.status = 'stopped'
  agent.updated_at = Date.now()
  await saveAgent(agent)
  ctx.body = { success: true, status: 'stopped' }
})

// POST /api/agents/:id/restart — restart agent
agentsRoutes.post('/api/agents/:id/restart', async (ctx) => {
  const { id } = ctx.params
  if (id === HERMES_MAIN_AGENT_ID) {
    ctx.status = 400
    ctx.body = { error: 'Hermes main agent is always managed by the Hermes service' }
    return
  }
  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  agent.status = 'starting'
  agent.updated_at = Date.now()
  await saveAgent(agent)

  // Simulate restart delay then set to running
  setTimeout(async () => {
    agent.status = 'running'
    agent.updated_at = Date.now()
    await saveAgent(agent)
  }, 1000)

  ctx.body = { success: true, status: 'starting' }
})

// GET /api/agents/:id/logs — get logs related to an agent
agentsRoutes.get('/api/agents/:id/logs', async (ctx) => {
  const { id } = ctx.params
  const agent = await loadAgent(id)
  if (!agent) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  const requestedLines = Number(ctx.query.lines || 100)
  const lines = Number.isFinite(requestedLines) ? Math.max(10, Math.min(1000, requestedLines)) : 100

  const candidatePaths = [
    resolve(logsDir, `${agent.name}.log`),
    resolve(logsDir, `${id}.log`),
    resolve(logsDir, 'agent.log'),
  ]

  for (const filePath of candidatePaths) {
    if (!existsSync(filePath)) continue
    try {
      const fileStat = await stat(filePath)
      if (!fileStat.isFile()) continue
      ctx.body = await tailFile(filePath, lines)
      return
    } catch {
      // try next candidate
    }
  }

  ctx.body = {
    logs: '',
    truncated: false,
    total_lines: 0,
  }
})

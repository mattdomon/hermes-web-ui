import Router from '@koa/router'
import { readdir, readFile, stat, writeFile, mkdir, copyFile } from 'fs/promises'
import { join, resolve } from 'path'
import { homedir } from 'os'
import YAML from 'js-yaml'
import { buildProviderModelMap, PROVIDER_PRESETS } from '../shared/providers'

// --- Auth / Credential Pool ---

interface CredentialPoolEntry {
  id: string
  label: string
  base_url: string
  access_token: string
  last_status?: string | null
}

interface AuthJson {
  credential_pool?: Record<string, CredentialPoolEntry[]>
}

interface OpenClawModelEntry {
  id?: string
  name?: string
}

interface OpenClawProviderEntry {
  apiKey?: string
  baseUrl?: string
  models?: OpenClawModelEntry[]
}

interface OpenClawConfig {
  models?: {
    providers?: Record<string, OpenClawProviderEntry>
  }
}

interface ProviderConfigResponse {
  provider: string
  label: string
  name: string
  base_url: string
  api_key: string
  model: string
  models: string[]
}

interface ProviderTestResponse {
  ok: boolean
  models: string[]
  count: number
  modelFound: boolean
  method: 'models' | 'chat-completions'
}

interface ModelRoutingEntry {
  provider: string
  model: string
  base_url?: string
  provider_label?: string
}

interface ModelRoutingResponse {
  primary: ModelRoutingEntry
  fallback: ModelRoutingEntry
  reasoning_effort: ReasoningEffort | ''
}

type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

const OPENCLAW_PROVIDER_PREFIX = 'openclaw:'
const OPENCLAW_IMPORTED_PREFIX = 'custom:openclaw-'
const GEMINI_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'
const VALID_REASONING_EFFORTS = new Set<ReasoningEffort>([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
])

function extractHttpStatus(error: unknown): number | null {
  const match = /HTTP\s+(\d+)/.exec(String((error as any)?.message || error || ''))
  return match ? Number(match[1]) : null
}

function isGeminiCompatibleBaseUrl(baseUrl: string): boolean {
  const normalized = normalizeProviderBaseUrl(baseUrl)
  return normalized === GEMINI_OPENAI_BASE_URL
}

function formatConnectionError(error: unknown, baseUrl: string = ''): string {
  const message = String((error as any)?.message || error || 'Connection failed')
  const status = extractHttpStatus(error)
  if (status === 401) {
    return '连接失败：API Key 无效或已过期，请检查凭证是否正确。'
  }
  if (status === 403) {
    return '连接失败：当前 API Key 没有访问该接口的权限。'
  }
  if (status === 404) {
    return '连接失败：请求地址不存在，请检查 Base URL 是否正确，或是否缺少 `/v1` 路径。'
  }
  if (status === 405) {
    return '连接失败：目标地址不支持当前 OpenAI 兼容接口，请检查 Base URL 是否指向正确的 API 根路径。'
  }
  if (status === 400) {
    return '连接失败：服务端拒绝了请求，请检查 Base URL、模型名称和接口兼容性。'
  }
  if (/timed out|timeout/i.test(message)) {
    if (isGeminiCompatibleBaseUrl(baseUrl)) {
      return '连接失败：访问 Google AI Studio 超时。请检查当前网络是否可直连 Google Gemini API；如果当前网络受限，请改用可访问 Google 的网络或 Gemini 中转地址。'
    }
    return '连接失败：请求超时，请检查网络或稍后重试。'
  }
  if (/fetch failed|network|ECONNREFUSED|ENOTFOUND/i.test(message)) {
    if (isGeminiCompatibleBaseUrl(baseUrl)) {
      return '连接失败：当前网络无法访问 Google AI Studio / Gemini API。请确认这台机器能访问 `generativelanguage.googleapis.com`；如果当前网络受限，请使用代理、科学网络，或改填你自己的 Gemini 中转 OpenAI 兼容地址。'
    }
    return '连接失败：无法访问该地址，请检查 Base URL、网络连通性或服务是否已启动。'
  }
  return `连接失败：${message}`
}

function normalizeProviderBaseUrl(baseUrl: string): string {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''

  if (
    /(^https?:\/\/)?generativelanguage\.googleapis\.com/i.test(trimmed)
    || /(^https?:\/\/)?aistudio\.google\.com/i.test(trimmed)
    || /(^https?:\/\/)?makersuite\.google\.com/i.test(trimmed)
  ) {
    return GEMINI_OPENAI_BASE_URL
  }

  return trimmed
}

function findPresetModelsByBaseUrl(baseUrl: string): string[] {
  const normalized = normalizeProviderBaseUrl(baseUrl)
  const preset = PROVIDER_PRESETS.find(item => normalizeProviderBaseUrl(item.base_url) === normalized)
  return Array.isArray(preset?.models) ? preset.models.filter(Boolean) : []
}

function normalizeReasoningEffort(value: unknown): ReasoningEffort | '' {
  const normalized = String(value || '').trim().toLowerCase()
  if (!normalized) {
    return ''
  }
  return VALID_REASONING_EFFORTS.has(normalized as ReasoningEffort)
    ? normalized as ReasoningEffort
    : ''
}

const authPath = resolve(homedir(), '.hermes', 'auth.json')
const openClawPath = resolve(homedir(), '.openclaw', 'openclaw.json')

async function loadAuthJson(): Promise<AuthJson | null> {
  try {
    const raw = await readFile(authPath, 'utf-8')
    return JSON.parse(raw) as AuthJson
  } catch {
    return null
  }
}

async function saveAuthJson(auth: AuthJson): Promise<void> {
  await writeFile(authPath, JSON.stringify(auth, null, 2) + '\n', 'utf-8')
}

async function loadOpenClawConfig(): Promise<OpenClawConfig | null> {
  try {
    const raw = await readFile(openClawPath, 'utf-8')
    return JSON.parse(raw) as OpenClawConfig
  } catch {
    return null
  }
}

async function saveOpenClawConfig(config: OpenClawConfig): Promise<void> {
  await writeFile(openClawPath, JSON.stringify(config, null, 2) + '\n', 'utf-8')
}

async function probeProviderModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const url = normalizeProviderBaseUrl(baseUrl) + '/models'
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  const data = await res.json() as { data?: Array<{ id: string }> }
  if (!Array.isArray(data.data)) {
    throw new Error('Unexpected response format')
  }
  return data.data.map(m => m.id).sort()
}

async function probeProviderChatCompletion(baseUrl: string, apiKey: string, model: string): Promise<void> {
  const url = normalizeProviderBaseUrl(baseUrl) + '/chat/completions'
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 1,
      temperature: 0,
      stream: false,
    }),
    signal: AbortSignal.timeout(12000),
  })

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
}

async function testProviderReachability(
  baseUrl: string,
  apiKey: string,
  model?: string,
  fallbackModels: string[] = [],
): Promise<ProviderTestResponse> {
  const inferredFallbackModels = fallbackModels.length > 0
    ? fallbackModels
    : findPresetModelsByBaseUrl(baseUrl)

  try {
    const models = await probeProviderModels(baseUrl, apiKey)
    return {
      ok: true,
      models,
      count: models.length,
      modelFound: model ? models.includes(model) : true,
      method: 'models',
    }
  } catch (err: any) {
    const status = extractHttpStatus(err)
    const fallbackModel = model || inferredFallbackModels[0]

    if ((status === 400 || status === 404) && fallbackModel) {
      try {
        await probeProviderChatCompletion(baseUrl, apiKey, fallbackModel)
        const resultModels = inferredFallbackModels.length > 0 ? inferredFallbackModels : [fallbackModel]
        return {
          ok: true,
          models: resultModels,
          count: resultModels.length,
          modelFound: resultModels.includes(fallbackModel),
          method: 'chat-completions',
        }
      } catch (chatErr: any) {
        const modelsStatus = extractHttpStatus(err)
        const chatStatus = extractHttpStatus(chatErr)
        if (modelsStatus === 404 && chatStatus === 404) {
          throw new Error('连接失败：`/models` 和 `/chat/completions` 都返回了 404，请检查 Base URL 是否正确，或是否缺少 `/v1` 路径。')
        }
        if (modelsStatus === 400 && chatStatus === 404) {
          throw new Error('连接失败：`/models` 返回 400，`/chat/completions` 返回 404。请检查当前地址是否为 OpenAI 兼容 API 根路径。')
        }
        if (modelsStatus === 404 && chatStatus === 400) {
          throw new Error('连接失败：`/models` 返回 404，`/chat/completions` 返回 400。请检查 Base URL 和模型名称是否正确。')
        }
        throw new Error(formatConnectionError(chatErr, baseUrl))
      }
    }

    throw new Error(formatConnectionError(err, baseUrl))
  }
}

function getOpenClawProviders(openClaw: OpenClawConfig | null) {
  const providers = openClaw?.models?.providers || {}

  return Object.entries(providers)
    .map(([providerKey, entry]) => {
      const baseUrl = normalizeProviderBaseUrl(String(entry?.baseUrl || ''))
      const apiKey = String(entry?.apiKey || '').trim()
      const models = Array.isArray(entry?.models)
        ? entry.models
          .map(model => String(model?.id || '').trim())
          .filter(Boolean)
        : []

      if (!baseUrl || !apiKey || models.length === 0) {
        return null
      }

      return {
        key: `${OPENCLAW_PROVIDER_PREFIX}${providerKey}`,
        sourceKey: providerKey,
        label: `OpenClaw / ${providerKey}`,
        base_url: baseUrl,
        token: apiKey,
        models: Array.from(new Set(models)),
      }
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
}

async function fetchProviderModels(baseUrl: string, apiKey: string): Promise<string[]> {
  try {
    return await probeProviderModels(baseUrl, apiKey)
  } catch (err: any) {
    console.error(`[available-models] ${baseUrl} failed: ${err.message}`)
    return []
  }
}

interface ConfiguredCustomProviderEntry {
  provider_key: string | undefined
  name: string
  base_url: string
  api_key: string | undefined
  model: string | undefined
}

function getConfiguredCustomProviders(config: Record<string, any>): ConfiguredCustomProviderEntry[] {
  if (!Array.isArray(config.custom_providers)) {
    return []
  }

  return (config.custom_providers as any[])
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null
      }

      const name = String(entry.name || '').trim()
      const base_url = normalizeProviderBaseUrl(String(entry.base_url || ''))
      if (!name || !base_url) {
        return null
      }

      const provider_key = String(entry.provider_key || '').trim() || undefined

      return {
        provider_key,
        name,
        base_url,
        api_key: String(entry.api_key || '').trim() || undefined,
        model: String(entry.model || '').trim() || undefined,
      }
    })
    .filter((entry): entry is ConfiguredCustomProviderEntry => Boolean(entry))
}

function findConfiguredCustomProvider(
  providerKey: string,
  baseUrl: string,
  config: Record<string, any>,
): ConfiguredCustomProviderEntry | null {
  const providers = getConfiguredCustomProviders(config)
  if (providers.length === 0) {
    return null
  }

  const exactKeyMatch = providers.find(entry => entry.provider_key === providerKey)
  if (exactKeyMatch) {
    return exactKeyMatch
  }

  if (providerKey.startsWith('custom:')) {
    const derivedKeyMatch = providers.find(entry => normalizeCustomProviderKey(entry.name) === providerKey)
    if (derivedKeyMatch) {
      return derivedKeyMatch
    }
  }

  const normalizedBaseUrl = normalizeProviderBaseUrl(baseUrl)
  if (!normalizedBaseUrl) {
    return null
  }

  const baseUrlMatches = providers.filter(entry => entry.base_url === normalizedBaseUrl)
  return baseUrlMatches.length === 1 ? baseUrlMatches[0] : null
}

function matchesConfiguredProviderEntry(entry: any, providerKey: string, fallbackName: string = ''): boolean {
  if (!entry || typeof entry !== 'object') {
    return false
  }

  const entryProviderKey = String(entry.provider_key || '').trim()
  if (entryProviderKey) {
    return entryProviderKey === providerKey
  }

  const entryName = String(entry.name || '').trim()
  if (providerKey.startsWith('custom:') && entryName && normalizeCustomProviderKey(entryName) === providerKey) {
    return true
  }

  return Boolean(fallbackName && entryName === fallbackName)
}

function resolveProviderDisplayLabel(
  providerKey: string,
  baseUrl: string,
  config: Record<string, any>,
  auth: AuthJson | null,
): string {
  if (!providerKey) {
    return ''
  }

  const configuredProvider = findConfiguredCustomProvider(providerKey, baseUrl, config)
  if (configuredProvider?.name) {
    return configuredProvider.name
  }

  const authLabel = String(auth?.credential_pool?.[providerKey]?.[0]?.label || '').trim()
  if (authLabel) {
    return authLabel
  }

  if (providerKey.startsWith(OPENCLAW_PROVIDER_PREFIX)) {
    return `OpenClaw / ${providerKey.slice(OPENCLAW_PROVIDER_PREFIX.length)}`
  }

  const preset = PROVIDER_PRESETS.find(item => item.value === providerKey)
  if (preset?.label) {
    return preset.label
  }

  return providerKey.replace(/^custom:/, '') || normalizeProviderBaseUrl(baseUrl)
}

async function resolveProviderConfig(
  poolKey: string,
  config: Record<string, any>,
  auth: AuthJson | null,
  openClaw: OpenClawConfig | null,
): Promise<ProviderConfigResponse | null> {
  const currentProvider = String(config.model?.provider || '').trim()
  const currentDefault = String(config.model?.default || '').trim()
  const configuredProvider = findConfiguredCustomProvider(poolKey, '', config)

  if (poolKey.startsWith('openclaw:')) {
    const providerId = poolKey.slice('openclaw:'.length)
    const provider = openClaw?.models?.providers?.[providerId]
    const baseUrl = normalizeProviderBaseUrl(String(provider?.baseUrl || ''))
    const apiKey = String(provider?.apiKey || '').trim()
    const models = Array.isArray(provider?.models)
      ? provider!.models!.map(model => String(model?.id || '').trim()).filter(Boolean)
      : []

    if (!provider || !baseUrl || !apiKey) {
      return null
    }

    const label = resolveProviderDisplayLabel(poolKey, baseUrl, config, auth)

    return {
      provider: poolKey,
      label,
      name: label,
      base_url: baseUrl,
      api_key: apiKey,
      model: currentProvider === poolKey && currentDefault ? currentDefault : (models[0] || ''),
      models,
    }
  }

  const entries = auth?.credential_pool?.[poolKey]
  if ((!Array.isArray(entries) || entries.length === 0) && !configuredProvider) {
    return null
  }

  const entry = Array.isArray(entries) ? (entries.find(e => e.last_status !== 'exhausted') || entries[0]) : null
  const baseUrl = configuredProvider?.base_url || normalizeProviderBaseUrl(String(entry?.base_url || ''))
  const apiKey = configuredProvider?.api_key || String(entry?.access_token || '').trim()
  if (!baseUrl || !apiKey) {
    return null
  }

  let models = configuredProvider?.model ? [configuredProvider.model] : (PROVIDER_MODEL_CATALOG[poolKey] || [])
  if (models.length === 0) {
    models = await fetchProviderModels(baseUrl, apiKey)
  }

  const label = resolveProviderDisplayLabel(poolKey, baseUrl, config, auth)

  return {
    provider: poolKey,
    label,
    name: label,
    base_url: baseUrl,
    api_key: apiKey,
    model: currentProvider === poolKey && currentDefault
      ? currentDefault
      : (configuredProvider?.model || models[0] || ''),
    models,
  }
}

async function buildModelRoutingResponse(
  config: Record<string, any>,
  auth: AuthJson | null,
  openClaw: OpenClawConfig | null,
): Promise<ModelRoutingResponse> {
  const primaryProvider = String(config.model?.provider || '').trim()
  const primaryModel = String(config.model?.default || '').trim()
  const primaryBaseUrl = await resolveProviderBaseUrl(primaryProvider, auth, openClaw, config)
    || normalizeProviderBaseUrl(String(config.model?.base_url || ''))

  const fallbackRaw = Array.isArray(config.fallback_providers) ? config.fallback_providers[0] : null
  const fallbackProvider = String(fallbackRaw?.provider || '').trim()
  const fallbackModel = String(fallbackRaw?.model || '').trim()
  const fallbackBaseUrl = await resolveProviderBaseUrl(fallbackProvider, auth, openClaw, config)
    || normalizeProviderBaseUrl(String(fallbackRaw?.base_url || ''))
  const reasoningEffort = normalizeReasoningEffort(config.agent?.reasoning_effort)

  return {
    primary: {
      provider: primaryProvider,
      provider_label: resolveProviderDisplayLabel(primaryProvider, primaryBaseUrl, config, auth),
      model: primaryModel,
      base_url: primaryBaseUrl,
    },
    fallback: {
      provider: fallbackProvider,
      provider_label: resolveProviderDisplayLabel(fallbackProvider, fallbackBaseUrl, config, auth),
      model: fallbackModel,
      base_url: fallbackBaseUrl,
    },
    reasoning_effort: reasoningEffort,
  }
}

function getImportedOpenClawPoolKey(sourceKey: string): string {
  return `${OPENCLAW_IMPORTED_PREFIX}${sourceKey}`
}

function normalizeCustomProviderKey(name: string): string {
  return `custom:${name.trim().toLowerCase().replace(/\s+/g, '-')}`
}

function findCredentialPoolKeyByModel(
  pool: Record<string, CredentialPoolEntry[]>,
  name: string,
  baseUrl: string,
): string | null {
  const normalizedName = name.trim()
  const normalizedBaseUrl = normalizeProviderBaseUrl(baseUrl)

  for (const [poolKey, entries] of Object.entries(pool)) {
    const entry = Array.isArray(entries) ? (entries.find(item => item.last_status !== 'exhausted') || entries[0]) : null
    if (!entry) continue

    const entryLabel = String(entry.label || '').trim()
    if (normalizedName && entryLabel === normalizedName) {
      return poolKey
    }
  }

  if (!normalizedBaseUrl) {
    return null
  }

  const baseUrlMatches = Object.entries(pool)
    .filter(([, entries]) => {
      const entry = Array.isArray(entries) ? (entries.find(item => item.last_status !== 'exhausted') || entries[0]) : null
      if (!entry) return false
      return normalizeProviderBaseUrl(String(entry.base_url || '')) === normalizedBaseUrl
    })
    .map(([poolKey]) => poolKey)

  if (baseUrlMatches.length === 1) {
    return baseUrlMatches[0]
  }

  return null
}

async function importOpenClawProviders(
  auth: AuthJson | null,
  config: Record<string, any>,
  openClaw: OpenClawConfig | null,
): Promise<{ auth: AuthJson; config: Record<string, any> }> {
  const nextAuth = auth || { credential_pool: {} }
  if (!nextAuth.credential_pool) nextAuth.credential_pool = {}

  if (!Array.isArray(config.custom_providers)) {
    config.custom_providers = []
  }

  const hiddenProviderKeys = new Set(getHiddenProviderKeys(config))
  let authChanged = false
  let configChanged = false

  for (const provider of getOpenClawProviders(openClaw)) {
    if (hiddenProviderKeys.has(provider.key)) continue

    const poolKey = getImportedOpenClawPoolKey(provider.sourceKey)
    if (!nextAuth.credential_pool[poolKey] || nextAuth.credential_pool[poolKey].length === 0) {
      nextAuth.credential_pool[poolKey] = [{
        id: `${poolKey}-${Date.now()}`,
        label: provider.label,
        base_url: provider.base_url,
        access_token: provider.token,
        last_status: null,
      }]
      authChanged = true
    }

    const importedName = provider.label
    const existingCustom = (config.custom_providers as any[]).find((entry: any) =>
      entry
      && typeof entry === 'object'
      && String(entry.name || '').trim() === importedName,
    )

    if (!existingCustom) {
      config.custom_providers.push({
        provider_key: poolKey,
        name: importedName,
        base_url: provider.base_url,
        api_key: provider.token,
        model: provider.models[0] || '',
      })
      configChanged = true
    }
  }

  if (authChanged) {
    await saveAuthJson(nextAuth)
  }
  if (configChanged) {
    await writeConfigYaml(config)
  }

  return { auth: nextAuth, config }
}

async function resolveProviderBaseUrl(
  providerKey: string,
  auth: AuthJson | null,
  openClaw: OpenClawConfig | null,
  config?: Record<string, any>,
): Promise<string> {
  if (!providerKey) return ''

  if (providerKey.startsWith('openclaw:')) {
    const providerId = providerKey.slice('openclaw:'.length)
    return normalizeProviderBaseUrl(String(openClaw?.models?.providers?.[providerId]?.baseUrl || ''))
  }

  const configuredProvider = config ? findConfiguredCustomProvider(providerKey, '', config) : null
  if (configuredProvider?.base_url) {
    return configuredProvider.base_url
  }

  const authBaseUrl = normalizeProviderBaseUrl(String(auth?.credential_pool?.[providerKey]?.[0]?.base_url || ''))
  if (authBaseUrl) return authBaseUrl

  const preset = PROVIDER_PRESETS.find(p => p.value === providerKey)
  return normalizeProviderBaseUrl(String(preset?.base_url || ''))
}

function syncProviderRoutingTargets(
  config: Record<string, any>,
  providerKey: string,
  baseUrl: string,
  model?: string,
) {
  const normalizedBaseUrl = normalizeProviderBaseUrl(baseUrl)
  const normalizedModel = String(model || '').trim()

  if (String(config.model?.provider || '').trim() === providerKey) {
    if (typeof config.model !== 'object' || config.model === null) {
      config.model = {}
    }
    if (normalizedModel) {
      config.model.default = normalizedModel
    }
    if (normalizedBaseUrl) {
      config.model.base_url = normalizedBaseUrl
    }
  }

  if (!Array.isArray(config.fallback_providers)) {
    return
  }

  for (const entry of config.fallback_providers as any[]) {
    if (!entry || typeof entry !== 'object') continue
    if (String(entry.provider || '').trim() !== providerKey) continue
    if (normalizedModel) {
      entry.model = normalizedModel
    }
    if (normalizedBaseUrl) {
      entry.base_url = normalizedBaseUrl
    }
  }
}

// --- Hardcoded model catalogs (single source: src/shared/providers.ts) ---
const PROVIDER_MODEL_CATALOG = buildProviderModelMap()

export const fsRoutes = new Router()

const hermesDir = resolve(homedir(), '.hermes')

// --- Types ---

interface SkillInfo {
  name: string
  description: string
  enabled: boolean
  display_name?: string
  display_name_zh?: string
}

interface SkillCategory {
  name: string
  description: string
  skills: SkillInfo[]
}

const HERMES_EVOLUTION_CATEGORY = 'hermes-evolution'

function parseFrontmatter(content: string): Record<string, any> {
  const lines = content.split('\n')
  if (lines[0]?.trim() !== '---') return {}
  const endIndex = lines.slice(1).findIndex(line => line.trim() === '---')
  if (endIndex === -1) return {}

  const yamlText = lines.slice(1, endIndex + 1).join('\n')
  try {
    return (YAML.load(yamlText) as Record<string, any>) || {}
  } catch {
    return {}
  }
}

function extractSkillDisplayNames(content: string): { display_name?: string; display_name_zh?: string } {
  const frontmatter = parseFrontmatter(content)
  const hermesMeta = frontmatter.metadata?.hermes || {}

  const display_name = String(
    frontmatter.title
    || frontmatter.display_name
    || hermesMeta.title
    || frontmatter.name
    || '',
  ).trim()

  const display_name_zh = String(
    frontmatter.title_zh
    || frontmatter.display_name_zh
    || hermesMeta.title_zh
    || hermesMeta.display_name_zh
    || frontmatter.name_zh
    || '',
  ).trim()

  return {
    display_name: display_name || undefined,
    display_name_zh: display_name_zh || undefined,
  }
}

// --- Helpers ---

function extractDescription(content: string): string {
  const lines = content.split('\n')
  let inFrontmatter = false
  let bodyStarted = false

  for (const line of lines) {
    if (!bodyStarted && line.trim() === '---') {
      if (!inFrontmatter) {
        inFrontmatter = true
        continue
      } else {
        inFrontmatter = false
        bodyStarted = true
        continue
      }
    }
    if (inFrontmatter) continue
    if (line.trim() === '') continue
    if (line.startsWith('#')) continue
    return line.trim().slice(0, 80)
  }
  return ''
}

async function safeReadFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf-8')
  } catch {
    return null
  }
}

async function safeStat(filePath: string): Promise<{ mtime: number } | null> {
  try {
    const s = await stat(filePath)
    return { mtime: Math.round(s.mtimeMs) }
  } catch {
    return null
  }
}

// --- Config YAML helpers ---

const configPath = resolve(homedir(), '.hermes/config.yaml')

async function readConfigYaml(): Promise<Record<string, any>> {
  const raw = await safeReadFile(configPath)
  if (!raw) return {}
  return (YAML.load(raw) as Record<string, any>) || {}
}

async function writeConfigYaml(config: Record<string, any>): Promise<void> {
  await copyFile(configPath, configPath + '.bak')
  const yamlStr = YAML.dump(config, {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  })
  await writeFile(configPath, yamlStr, 'utf-8')
}

function getHiddenProviderKeys(config: Record<string, any>): string[] {
  const list = config.web_ui?.hidden_provider_keys
  return Array.isArray(list) ? list.map(item => String(item || '').trim()).filter(Boolean) : []
}

function resolveSkillDir(category: string, skill: string): string {
  if (category === HERMES_EVOLUTION_CATEGORY) {
    return join(hermesDir, 'skills', skill)
  }
  return join(hermesDir, 'skills', category, skill)
}

// --- Skills Routes ---

// List all skills grouped by category
fsRoutes.get('/api/skills', async (ctx) => {
  const skillsDir = join(hermesDir, 'skills')

  try {
    // Read disabled skills list from config.yaml
    const config = await readConfigYaml()
    const disabledList: string[] = config.skills?.disabled || []

    const entries = await readdir(skillsDir, { withFileTypes: true })
    const categories: SkillCategory[] = []

    const rootSkills: SkillInfo[] = []

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue

      const directSkillMd = await safeReadFile(join(skillsDir, entry.name, 'SKILL.md'))
      if (directSkillMd) {
        const labels = extractSkillDisplayNames(directSkillMd)
        rootSkills.push({
          name: entry.name,
          description: extractDescription(directSkillMd),
          enabled: !disabledList.includes(entry.name),
          ...labels,
        })
        continue
      }

      const catDir = join(skillsDir, entry.name)
      const catDesc = await safeReadFile(join(catDir, 'DESCRIPTION.md'))
      const catDescription = catDesc ? catDesc.trim().split('\n')[0].replace(/^#+\s*/, '').slice(0, 100) : ''

      const skillEntries = await readdir(catDir, { withFileTypes: true })
      const skills: SkillInfo[] = []

      for (const se of skillEntries) {
        if (!se.isDirectory()) continue
        const skillMd = await safeReadFile(join(catDir, se.name, 'SKILL.md'))
        if (skillMd) {
          const labels = extractSkillDisplayNames(skillMd)
          skills.push({
            name: se.name,
            description: extractDescription(skillMd),
            enabled: !disabledList.includes(se.name),
            ...labels,
          })
        }
      }

      if (skills.length > 0) {
        categories.push({ name: entry.name, description: catDescription, skills })
      }
    }

    if (rootSkills.length > 0) {
      categories.push({
        name: HERMES_EVOLUTION_CATEGORY,
        description: 'Hermes 自动沉淀与自进化生成的技能',
        skills: rootSkills,
      })
    }

    categories.sort((a, b) => a.name.localeCompare(b.name))
    for (const cat of categories) {
      cat.skills.sort((a, b) => a.name.localeCompare(b.name))
    }

    ctx.body = { categories }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: `Failed to read skills directory: ${err.message}` }
  }
})

// Toggle skill enabled/disabled via config.yaml skills.disabled
fsRoutes.put('/api/skills/toggle', async (ctx) => {
  const { name, enabled } = ctx.request.body as { name?: string; enabled?: boolean }

  if (!name || typeof enabled !== 'boolean') {
    ctx.status = 400
    ctx.body = { error: 'Missing name or enabled flag' }
    return
  }

  try {
    const config = await readConfigYaml()
    if (!config.skills) config.skills = {}
    if (!Array.isArray(config.skills.disabled)) config.skills.disabled = []

    const disabled = config.skills.disabled as string[]
    const idx = disabled.indexOf(name)

    if (enabled) {
      // Enable: remove from disabled list
      if (idx !== -1) disabled.splice(idx, 1)
    } else {
      // Disable: add to disabled list
      if (idx === -1) disabled.push(name)
    }

    await writeConfigYaml(config)
    ctx.body = { success: true }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// List files in a skill directory
async function listFilesRecursive(dir: string, prefix: string): Promise<{ path: string; name: string }[]> {
  const result: { path: string; name: string }[] = []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return result
  }
  for (const entry of entries) {
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      result.push(...await listFilesRecursive(join(dir, entry.name), relPath))
    } else {
      result.push({ path: relPath, name: entry.name })
    }
  }
  return result
}

fsRoutes.get('/api/skills/:category/:skill/files', async (ctx) => {
  const { category, skill } = ctx.params
  const skillDir = resolveSkillDir(category, skill)

  try {
    const allFiles = await listFilesRecursive(skillDir, '')
    const files = allFiles.filter(f => f.path !== 'SKILL.md')
    ctx.body = { files }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// Read a specific file under skills/
fsRoutes.get('/api/skills/:path(.+)', async (ctx) => {
  const filePath = ctx.params.path
  const normalizedPath = filePath.startsWith(`${HERMES_EVOLUTION_CATEGORY}/`)
    ? filePath.replace(`${HERMES_EVOLUTION_CATEGORY}/`, '')
    : filePath
  const fullPath = resolve(join(hermesDir, 'skills', normalizedPath))

  if (!fullPath.startsWith(join(hermesDir, 'skills'))) {
    ctx.status = 403
    ctx.body = { error: 'Access denied' }
    return
  }

  const content = await safeReadFile(fullPath)
  if (content === null) {
    ctx.status = 404
    ctx.body = { error: 'File not found' }
    return
  }

  ctx.body = { content }
})

// --- Memory Routes ---

fsRoutes.get('/api/memory', async (ctx) => {
  const memoryPath = join(hermesDir, 'memories', 'MEMORY.md')
  const userPath = join(hermesDir, 'memories', 'USER.md')

  const [memory, user, memoryStat, userStat] = await Promise.all([
    safeReadFile(memoryPath),
    safeReadFile(userPath),
    safeStat(memoryPath),
    safeStat(userPath),
  ])

  ctx.body = {
    memory: memory || '',
    user: user || '',
    memory_mtime: memoryStat?.mtime || null,
    user_mtime: userStat?.mtime || null,
  }
})

fsRoutes.post('/api/memory', async (ctx) => {
  const { section, content } = ctx.request.body as { section: string; content: string }

  if (!section || !content) {
    ctx.status = 400
    ctx.body = { error: 'Missing section or content' }
    return
  }

  if (section !== 'memory' && section !== 'user') {
    ctx.status = 400
    ctx.body = { error: 'Section must be "memory" or "user"' }
    return
  }

  const fileName = section === 'memory' ? 'MEMORY.md' : 'USER.md'
  const filePath = join(hermesDir, 'memories', fileName)

  try {
    await writeFile(filePath, content, 'utf-8')
    ctx.body = { success: true }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// --- Config Model Routes ---

interface ModelInfo {
  id: string
  label: string
}

interface ModelGroup {
  provider: string
  models: ModelInfo[]
}

// Build model list from user's actual config.yaml using js-yaml
function buildModelGroups(config: Record<string, any>): { default: string; groups: ModelGroup[] } {
  let defaultModel = ''
  let defaultProvider = ''
  const groups: ModelGroup[] = []
  const allModelIds = new Set<string>()

  // 1. Extract current model
  const modelSection = config.model
  if (typeof modelSection === 'object' && modelSection !== null) {
    defaultModel = String(modelSection.default || '').trim()
    defaultProvider = String(modelSection.provider || '').trim()
  } else if (typeof modelSection === 'string') {
    defaultModel = modelSection.trim()
  }

  // 2. Extract custom_providers section
  const customProviders = config.custom_providers
  if (Array.isArray(customProviders)) {
    const customModels: ModelInfo[] = []
    for (const entry of customProviders) {
      if (entry && typeof entry === 'object') {
        const cName = String(entry.name || '').trim()
        const cModel = String(entry.model || '').trim()
        if (cName && cModel) {
          customModels.push({ id: cModel, label: `${cName}: ${cModel}` })
          allModelIds.add(cModel)
        }
      }
    }
    if (customModels.length > 0) {
      groups.push({ provider: 'Custom', models: customModels })
    }
  }

  // 3. Add current default model (if not already in custom_providers)
  if (defaultModel && !allModelIds.has(defaultModel)) {
    groups.unshift({ provider: 'Current', models: [{ id: defaultModel, label: defaultModel }] })
  }

  return { default: defaultModel, groups }
}

// GET /api/available-models — fetch models from all credential pool endpoints
fsRoutes.get('/api/available-models', async (ctx) => {
  try {
    let auth = await loadAuthJson()
    const openClaw = await loadOpenClawConfig()
    let config = await readConfigYaml()
    const imported = await importOpenClawProviders(auth, config, openClaw)
    auth = imported.auth
    config = imported.config
    const pool = auth?.credential_pool || {}
    const hiddenProviderKeys = new Set(getHiddenProviderKeys(config))
    const modelSection = config.model
    let currentDefault = ''
    let currentProvider = ''
    if (typeof modelSection === 'object' && modelSection !== null) {
      currentDefault = String(modelSection.default || '').trim()
      currentProvider = String(modelSection.provider || '').trim()
    } else if (typeof modelSection === 'string') {
      currentDefault = modelSection.trim()
    }

    // Collect unique endpoints from credential pool
    const endpoints: Array<{ key: string; label: string; base_url: string; token: string }> = []

    for (const [providerKey, entries] of Object.entries(pool)) {
      if (hiddenProviderKeys.has(providerKey)) continue
      if (!Array.isArray(entries) || entries.length === 0) continue
      const entry = entries.find(e => e.last_status !== 'exhausted') || entries[0]
      if (!entry?.base_url || !entry?.access_token) continue
      const configuredProvider = findConfiguredCustomProvider(providerKey, String(entry.base_url || ''), config)
      const baseUrl = configuredProvider?.base_url || normalizeProviderBaseUrl(entry.base_url)
      const token = configuredProvider?.api_key || entry.access_token
      endpoints.push({
        key: providerKey,
        label: resolveProviderDisplayLabel(providerKey, baseUrl, config, auth),
        base_url: baseUrl,
        token,
      })
    }

    // Resolve models: hardcoded catalog first, live probe as fallback
    const groups: Array<{ provider: string; label: string; base_url: string; models: string[] }> = []
    const liveEndpoints: typeof endpoints = []

    for (const ep of endpoints) {
      const catalogModels = PROVIDER_MODEL_CATALOG[ep.key]
      if (catalogModels && catalogModels.length > 0) {
        groups.push({ provider: ep.key, label: ep.label, base_url: ep.base_url, models: catalogModels })
      } else {
        liveEndpoints.push(ep)
      }
    }

    if (liveEndpoints.length > 0) {
      const results = await Promise.allSettled(
        liveEndpoints.map(async ep => {
          const models = await fetchProviderModels(ep.base_url, ep.token)
          return { ...ep, models }
        }),
      )

      for (const result of results) {
        if (result.status === 'fulfilled' && result.value.models.length > 0) {
          const { key, label, base_url, models } = result.value
          groups.push({ provider: key, label, base_url, models })
        } else if (result.status === 'rejected') {
          console.error(`[available-models] Failed: ${result.reason?.message || result.reason}`)
        }
      }
    }

    const existingProviders = new Set(groups.map(group => group.provider))
    if (Array.isArray(config.custom_providers)) {
      for (const entry of config.custom_providers as any[]) {
        if (!entry || typeof entry !== 'object') continue

        const label = String(entry.name || '').trim()
        const base_url = normalizeProviderBaseUrl(String(entry.base_url || ''))
        const model = String(entry.model || '').trim()
        if (!label || !base_url || !model) continue

        const providerKey = String(entry.provider_key || '').trim()
        const poolKey = providerKey
          || findCredentialPoolKeyByModel(pool, label, base_url)
          || normalizeCustomProviderKey(label)
        if (hiddenProviderKeys.has(poolKey) || existingProviders.has(poolKey)) continue

        groups.push({
          provider: poolKey,
          label: resolveProviderDisplayLabel(poolKey, base_url, config, auth),
          base_url,
          models: [model],
        })
        existingProviders.add(poolKey)
      }
    }

    // Fallback: if no providers returned models, fall back to config.yaml parsing
    if (groups.length === 0) {
      const fallback = buildModelGroups(config)
      ctx.body = fallback
      return
    }

    ctx.body = { default: currentDefault, provider: currentProvider, groups }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// GET /api/config/models
fsRoutes.get('/api/config/models', async (ctx) => {
  try {
    const config = await readConfigYaml()
    ctx.body = buildModelGroups(config)
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// GET /api/config/model-routing
fsRoutes.get('/api/config/model-routing', async (ctx) => {
  try {
    const config = await readConfigYaml()
    const auth = await loadAuthJson()
    const openClaw = await loadOpenClawConfig()
    ctx.body = await buildModelRoutingResponse(config, auth, openClaw)
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// PUT /api/config/model-routing
fsRoutes.put('/api/config/model-routing', async (ctx) => {
  const requestBody = (ctx.request.body || {}) as {
    primary?: ModelRoutingEntry
    fallback?: ModelRoutingEntry
    reasoning_effort?: string
  }
  const { primary, fallback } = requestBody

  if (!primary?.provider || !primary?.model) {
    ctx.status = 400
    ctx.body = { error: 'Missing primary provider or model' }
    return
  }

  const reasoningEffortProvided = Object.prototype.hasOwnProperty.call(requestBody, 'reasoning_effort')
  const normalizedReasoningEffort = normalizeReasoningEffort(requestBody.reasoning_effort)

  if (reasoningEffortProvided && requestBody.reasoning_effort && !normalizedReasoningEffort) {
    ctx.status = 400
    ctx.body = { error: 'Invalid reasoning_effort' }
    return
  }

  try {
    const config = await readConfigYaml()
    const auth = await loadAuthJson()
    const openClaw = await loadOpenClawConfig()

    if (typeof config.model !== 'object' || config.model === null) {
      config.model = {}
    }

    config.model.provider = primary.provider
    config.model.default = primary.model
    config.model.base_url = normalizeProviderBaseUrl(
      primary.base_url || await resolveProviderBaseUrl(primary.provider, auth, openClaw, config),
    )

    const extraFallbacks = Array.isArray(config.fallback_providers)
      ? (config.fallback_providers as any[]).slice(1)
      : []

    if (fallback?.provider && fallback?.model) {
      const nextFallback = {
        provider: fallback.provider,
        model: fallback.model,
      } as Record<string, any>

      const fallbackBaseUrl = fallback.base_url
        || await resolveProviderBaseUrl(fallback.provider, auth, openClaw, config)
      if (fallbackBaseUrl) {
        nextFallback.base_url = normalizeProviderBaseUrl(fallbackBaseUrl)
      }

      config.fallback_providers = [nextFallback, ...extraFallbacks]
    } else {
      config.fallback_providers = extraFallbacks
    }

    if (reasoningEffortProvided) {
      if (typeof config.agent !== 'object' || config.agent === null) {
        config.agent = {}
      }

      if (normalizedReasoningEffort) {
        config.agent.reasoning_effort = normalizedReasoningEffort
      } else if (typeof config.agent === 'object' && config.agent !== null) {
        delete config.agent.reasoning_effort
      }
    }

    await writeConfigYaml(config)
    ctx.body = await buildModelRoutingResponse(config, auth, openClaw)
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// GET /api/config/providers/:poolKey
fsRoutes.get('/api/config/providers/:poolKey', async (ctx) => {
  const poolKey = decodeURIComponent(ctx.params.poolKey)

  try {
    const config = await readConfigYaml()
    const auth = await loadAuthJson()
    const openClaw = await loadOpenClawConfig()
    const provider = await resolveProviderConfig(poolKey, config, auth, openClaw)

    if (!provider) {
      ctx.status = 404
      ctx.body = { error: `Provider "${poolKey}" not found` }
      return
    }

    ctx.body = provider
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// PUT /api/config/model
fsRoutes.put('/api/config/model', async (ctx) => {
  const { default: defaultModel, provider: reqProvider } = ctx.request.body as {
    default: string
    provider?: string
  }

  if (!defaultModel) {
    ctx.status = 400
    ctx.body = { error: 'Missing default model' }
    return
  }

  try {
    const config = await readConfigYaml()
    const auth = await loadAuthJson() || { credential_pool: {} }
    const openClaw = await loadOpenClawConfig()

    if (typeof config.model !== 'object' || config.model === null) {
      config.model = {}
    }

    if (!auth.credential_pool) {
      auth.credential_pool = {}
    }

    if (reqProvider?.startsWith('openclaw:')) {
      const providerId = reqProvider.slice('openclaw:'.length)
      const provider = openClaw?.models?.providers?.[providerId]
      const baseUrl = normalizeProviderBaseUrl(String(provider?.baseUrl || ''))
      const apiKey = String(provider?.apiKey || '').trim()
      const providerName = `OpenClaw ${providerId}`

      if (!baseUrl || !apiKey) {
        ctx.status = 400
        ctx.body = { error: `OpenClaw provider "${providerId}" is missing baseUrl or apiKey` }
        return
      }

      if (!Array.isArray(config.custom_providers)) {
        config.custom_providers = []
      }

      const existingCustom = config.custom_providers.find((entry: any) =>
        matchesConfiguredProviderEntry(entry, reqProvider, providerName),
      )

      if (existingCustom) {
        existingCustom.provider_key = reqProvider
        existingCustom.base_url = baseUrl
        existingCustom.api_key = apiKey
        existingCustom.model = defaultModel
      } else {
        config.custom_providers.push({
          provider_key: reqProvider,
          name: providerName,
          base_url: baseUrl,
          api_key: apiKey,
          model: defaultModel,
        })
      }

      auth.credential_pool[reqProvider] = [{
        id: `${reqProvider}-${Date.now()}`,
        label: providerName,
        base_url: baseUrl,
        access_token: apiKey,
        last_status: null,
      }]
      await saveAuthJson(auth)
    }

    config.model.default = defaultModel
    if (reqProvider) {
      config.model.provider = reqProvider
      config.model.base_url = await resolveProviderBaseUrl(reqProvider, auth, openClaw, config)
    }

    await writeConfigYaml(config)
    ctx.body = {
      success: true,
      default: String(config.model?.default || '').trim(),
      provider: String(config.model?.provider || '').trim(),
      base_url: normalizeProviderBaseUrl(String(config.model?.base_url || '')),
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// POST /api/config/providers/test
fsRoutes.post('/api/config/providers/test', async (ctx) => {
  const { base_url, api_key, model, models } = ctx.request.body as {
    base_url?: string
    api_key?: string
    model?: string
    models?: string[]
  }

  if (!base_url || !api_key) {
    ctx.status = 400
    ctx.body = { error: 'Missing base_url or api_key' }
    return
  }

  try {
    ctx.body = await testProviderReachability(base_url, api_key, model, Array.isArray(models) ? models : [])
  } catch (err: any) {
    ctx.status = 400
    ctx.body = { error: err.message }
  }
})

// POST /api/config/providers
fsRoutes.post('/api/config/providers', async (ctx) => {
  const { name, base_url, api_key, model, providerKey } = ctx.request.body as {
    name: string
    base_url: string
    api_key: string
    model: string
    providerKey?: string | null
  }

  if (!name || !base_url || !model) {
    ctx.status = 400
    ctx.body = { error: 'Missing name, base_url, or model' }
    return
  }

  if (!api_key) {
    ctx.status = 400
    ctx.body = { error: 'Missing API key' }
    return
  }

  try {
    const config = await readConfigYaml()
    if (!Array.isArray(config.custom_providers)) {
      config.custom_providers = []
    }

    const normalizedName = name.trim()
    const normalizedBaseUrl = normalizeProviderBaseUrl(base_url)
    const normalizedApiKey = api_key.trim()
    const normalizedModel = model.trim()
    const poolKey = providerKey || normalizeCustomProviderKey(normalizedName)

    const existingCustomIndex = config.custom_providers.findIndex((entry: any) =>
      matchesConfiguredProviderEntry(entry, poolKey, normalizedName),
    )

    const nextCustomProvider = {
      provider_key: poolKey,
      name: normalizedName,
      base_url: normalizedBaseUrl,
      api_key: normalizedApiKey,
      model: normalizedModel,
    }

    if (existingCustomIndex >= 0) {
      config.custom_providers[existingCustomIndex] = nextCustomProvider
    } else {
      config.custom_providers.push(nextCustomProvider)
    }

    const auth = await loadAuthJson() || { credential_pool: {} }
    if (!auth.credential_pool) auth.credential_pool = {}

    auth.credential_pool[poolKey] = [{
      id: `${poolKey}-${Date.now()}`,
      label: normalizedName,
      base_url: normalizedBaseUrl,
      access_token: normalizedApiKey,
      last_status: null,
    }]

    syncProviderRoutingTargets(config, poolKey, normalizedBaseUrl, normalizedModel)

    await saveAuthJson(auth)
    await writeConfigYaml(config)

    ctx.body = { success: true, provider: poolKey }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// PUT /api/config/providers/:poolKey
fsRoutes.put('/api/config/providers/:poolKey', async (ctx) => {
  const poolKey = decodeURIComponent(ctx.params.poolKey)
  const { name, base_url, api_key, model } = ctx.request.body as {
    name?: string
    base_url?: string
    api_key?: string
    model?: string
  }

  if (!base_url || !api_key || !model) {
    ctx.status = 400
    ctx.body = { error: 'Missing base_url, api_key, or model' }
    return
  }

  try {
    const config = await readConfigYaml()
    const auth = await loadAuthJson() || { credential_pool: {} }
    if (!auth.credential_pool) auth.credential_pool = {}
    const normalizedBaseUrl = normalizeProviderBaseUrl(base_url)
    const normalizedApiKey = api_key.trim()
    const normalizedModel = model.trim()
    const normalizedName = name?.trim()
    const previousProviderName = poolKey.startsWith('openclaw:')
      ? `OpenClaw ${poolKey.slice('openclaw:'.length)}`
      : String(auth.credential_pool?.[poolKey]?.[0]?.label || '').trim()

    if (poolKey.startsWith('openclaw:')) {
      const openClaw = await loadOpenClawConfig()
      const providerId = poolKey.slice('openclaw:'.length)
      const provider = openClaw?.models?.providers?.[providerId]

      if (!openClaw || !provider) {
        ctx.status = 404
        ctx.body = { error: `Provider "${poolKey}" not found` }
        return
      }

      provider.baseUrl = normalizedBaseUrl
      provider.apiKey = normalizedApiKey
      if (!Array.isArray(provider.models)) {
        provider.models = []
      }
      if (!provider.models.some(entry => String(entry?.id || '').trim() === normalizedModel)) {
        provider.models.push({ id: normalizedModel, name: normalizedModel })
      }
      await saveOpenClawConfig(openClaw)

      auth.credential_pool[poolKey] = [{
        id: `${poolKey}-${Date.now()}`,
        label: normalizedName || `OpenClaw ${providerId}`,
        base_url: normalizedBaseUrl,
        access_token: normalizedApiKey,
        last_status: null,
      }]
    } else {
      const entries = auth.credential_pool[poolKey]
      if (!Array.isArray(entries) || entries.length === 0) {
        ctx.status = 404
        ctx.body = { error: `Provider "${poolKey}" not found` }
        return
      }

      for (const entry of entries) {
        entry.base_url = normalizedBaseUrl
        entry.access_token = normalizedApiKey
        if (normalizedName) {
          entry.label = normalizedName
        }
      }
    }
    await saveAuthJson(auth)

    if (Array.isArray(config.custom_providers)) {
      for (const entry of config.custom_providers as any[]) {
        if (matchesConfiguredProviderEntry(entry, poolKey, previousProviderName)) {
          entry.provider_key = poolKey
          if (normalizedName) {
            entry.name = normalizedName
          }
          entry.base_url = normalizedBaseUrl
          entry.api_key = normalizedApiKey
          entry.model = normalizedModel
        }
      }
    }

    syncProviderRoutingTargets(config, poolKey, normalizedBaseUrl, normalizedModel)

    await writeConfigYaml(config)
    ctx.body = { success: true }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// POST /api/config/providers/:poolKey/test
fsRoutes.post('/api/config/providers/:poolKey/test', async (ctx) => {
  const poolKey = decodeURIComponent(ctx.params.poolKey)

  try {
    const config = await readConfigYaml()
    const auth = await loadAuthJson()
    const openClaw = await loadOpenClawConfig()
    const provider = await resolveProviderConfig(poolKey, config, auth, openClaw)

    if (!provider) {
      ctx.status = 404
      ctx.body = { error: `Provider "${poolKey}" not found` }
      return
    }

    ctx.body = await testProviderReachability(
      provider.base_url,
      provider.api_key,
      provider.model || undefined,
      provider.models,
    )
  } catch (err: any) {
    ctx.status = 400
    ctx.body = { error: err.message }
  }
})

// DELETE /api/config/providers/:poolKey
fsRoutes.delete('/api/config/providers/:poolKey', async (ctx) => {
  const poolKey = decodeURIComponent(ctx.params.poolKey)

  try {
    const auth = await loadAuthJson()
    const config = await readConfigYaml()

    if (poolKey.startsWith(OPENCLAW_PROVIDER_PREFIX) || poolKey.startsWith(OPENCLAW_IMPORTED_PREFIX)) {
      const sourceId = poolKey.startsWith(OPENCLAW_PROVIDER_PREFIX)
        ? poolKey.slice(OPENCLAW_PROVIDER_PREFIX.length)
        : poolKey.slice(OPENCLAW_IMPORTED_PREFIX.length)
      const hiddenSourceKey = `${OPENCLAW_PROVIDER_PREFIX}${sourceId}`
      const hidden = new Set(getHiddenProviderKeys(config))
      hidden.add(hiddenSourceKey)
      if (!config.web_ui || typeof config.web_ui !== 'object') {
        config.web_ui = {}
      }
      config.web_ui.hidden_provider_keys = Array.from(hidden)

      if (auth?.credential_pool && poolKey in auth.credential_pool) {
        delete auth.credential_pool[poolKey]
        await saveAuthJson(auth)
      }

      const importedPoolKey = getImportedOpenClawPoolKey(sourceId)
      if (auth?.credential_pool && importedPoolKey in auth.credential_pool) {
        delete auth.credential_pool[importedPoolKey]
        await saveAuthJson(auth)
      }

      if (Array.isArray(config.custom_providers)) {
        const providerName = `OpenClaw / ${sourceId}`
        config.custom_providers = (config.custom_providers as any[]).filter(
          (entry: any) => (
            !matchesConfiguredProviderEntry(entry, hiddenSourceKey, providerName)
            && !matchesConfiguredProviderEntry(entry, importedPoolKey, providerName)
          ),
        )
      }

      await writeConfigYaml(config)
      ctx.body = { success: true }
      return
    }

    if (!auth?.credential_pool) {
      ctx.status = 404
      ctx.body = { error: 'No credential pool found' }
      return
    }

    const keys = Object.keys(auth.credential_pool)

    if (keys.length <= 1) {
      ctx.status = 400
      ctx.body = { error: 'Cannot delete the last provider' }
      return
    }

    if (!(poolKey in auth.credential_pool)) {
      ctx.status = 404
      ctx.body = { error: `Provider "${poolKey}" not found` }
      return
    }

    // Check if this is the current active provider
    const currentProvider = config.model?.provider
    const isCurrent = currentProvider === poolKey

    // Save details before deleting
    const deletedProviderName = String(auth.credential_pool[poolKey]?.[0]?.label || '').trim()

    // 1. Delete from auth.json
    delete auth.credential_pool[poolKey]
    await saveAuthJson(auth)

    // 2. Remove matching entry from config.yaml custom_providers
    if (Array.isArray(config.custom_providers)) {
      config.custom_providers = (config.custom_providers as any[]).filter(
        (entry: any) => !matchesConfiguredProviderEntry(entry, poolKey, deletedProviderName),
      )
    }

    // 3. If was the current provider, switch to first remaining
    if (isCurrent) {
      const remainingKeys = Object.keys(auth.credential_pool)
      if (remainingKeys.length > 0) {
        const fallback = remainingKeys[0]
        const fallbackEntry = auth.credential_pool[fallback]?.[0]
        const catalogModels = PROVIDER_MODEL_CATALOG[fallback] || []
        const fallbackModel = catalogModels[0] || fallbackEntry?.label || fallback

        if (typeof config.model !== 'object' || config.model === null) {
          config.model = {}
        }
        config.model.default = fallbackModel
        config.model.provider = fallback
        config.model.base_url = normalizeProviderBaseUrl(String(fallbackEntry?.base_url || ''))
        await writeConfigYaml(config)
      } else {
        await writeConfigYaml(config)
      }
    } else {
      await writeConfigYaml(config)
    }

    ctx.body = { success: true }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

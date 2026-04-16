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
}

const OPENCLAW_PROVIDER_PREFIX = 'openclaw:'
const OPENCLAW_IMPORTED_PREFIX = 'custom:openclaw-'

function extractHttpStatus(error: unknown): number | null {
  const match = /HTTP\s+(\d+)/.exec(String((error as any)?.message || error || ''))
  return match ? Number(match[1]) : null
}

function formatConnectionError(error: unknown): string {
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
    return '连接失败：请求超时，请检查网络或稍后重试。'
  }
  if (/fetch failed|network|ECONNREFUSED|ENOTFOUND/i.test(message)) {
    return '连接失败：无法访问该地址，请检查 Base URL、网络连通性或服务是否已启动。'
  }
  return `连接失败：${message}`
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
  const url = baseUrl.replace(/\/+$/, '') + '/models'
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
  const url = baseUrl.replace(/\/+$/, '') + '/chat/completions'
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
    const fallbackModel = model || fallbackModels[0]

    if ((status === 400 || status === 404) && fallbackModel) {
      try {
        await probeProviderChatCompletion(baseUrl, apiKey, fallbackModel)
        const resultModels = fallbackModels.length > 0 ? fallbackModels : [fallbackModel]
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
        throw new Error(formatConnectionError(chatErr))
      }
    }

    throw new Error(formatConnectionError(err))
  }
}

function getOpenClawProviders(openClaw: OpenClawConfig | null) {
  const providers = openClaw?.models?.providers || {}

  return Object.entries(providers)
    .map(([providerKey, entry]) => {
      const baseUrl = String(entry?.baseUrl || '').trim().replace(/\/+$/, '')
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

async function resolveProviderConfig(
  poolKey: string,
  config: Record<string, any>,
  auth: AuthJson | null,
  openClaw: OpenClawConfig | null,
): Promise<ProviderConfigResponse | null> {
  const currentProvider = String(config.model?.provider || '').trim()
  const currentDefault = String(config.model?.default || '').trim()

  if (poolKey.startsWith('openclaw:')) {
    const providerId = poolKey.slice('openclaw:'.length)
    const provider = openClaw?.models?.providers?.[providerId]
    const baseUrl = String(provider?.baseUrl || '').trim().replace(/\/+$/, '')
    const apiKey = String(provider?.apiKey || '').trim()
    const models = Array.isArray(provider?.models)
      ? provider!.models!.map(model => String(model?.id || '').trim()).filter(Boolean)
      : []

    if (!provider || !baseUrl || !apiKey) {
      return null
    }

    return {
      provider: poolKey,
      label: auth?.credential_pool?.[poolKey]?.[0]?.label || `OpenClaw / ${providerId}`,
      name: auth?.credential_pool?.[poolKey]?.[0]?.label || `OpenClaw ${providerId}`,
      base_url: baseUrl,
      api_key: apiKey,
      model: currentProvider === poolKey && currentDefault ? currentDefault : (models[0] || ''),
      models,
    }
  }

  const entries = auth?.credential_pool?.[poolKey]
  if (!Array.isArray(entries) || entries.length === 0) {
    return null
  }

  const entry = entries.find(e => e.last_status !== 'exhausted') || entries[0]
  const baseUrl = String(entry?.base_url || '').trim().replace(/\/+$/, '')
  const apiKey = String(entry?.access_token || '').trim()
  if (!baseUrl || !apiKey) {
    return null
  }

  let models = PROVIDER_MODEL_CATALOG[poolKey] || []
  if (models.length === 0) {
    models = await fetchProviderModels(baseUrl, apiKey)
  }

  return {
    provider: poolKey,
    label: entry.label || poolKey.replace(/^custom:/, '') || baseUrl,
    name: entry.label || poolKey.replace(/^custom:/, '') || baseUrl,
    base_url: baseUrl,
    api_key: apiKey,
    model: currentProvider === poolKey && currentDefault ? currentDefault : (models[0] || ''),
    models,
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
  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, '')

  for (const [poolKey, entries] of Object.entries(pool)) {
    const entry = Array.isArray(entries) ? (entries.find(item => item.last_status !== 'exhausted') || entries[0]) : null
    if (!entry) continue

    const entryLabel = String(entry.label || '').trim()
    const entryBaseUrl = String(entry.base_url || '').trim().replace(/\/+$/, '')
    if ((normalizedName && entryLabel === normalizedName) || (normalizedBaseUrl && entryBaseUrl === normalizedBaseUrl)) {
      return poolKey
    }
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
): Promise<string> {
  if (!providerKey) return ''

  if (providerKey.startsWith('openclaw:')) {
    const providerId = providerKey.slice('openclaw:'.length)
    return String(openClaw?.models?.providers?.[providerId]?.baseUrl || '').trim().replace(/\/+$/, '')
  }

  const authBaseUrl = String(auth?.credential_pool?.[providerKey]?.[0]?.base_url || '').trim().replace(/\/+$/, '')
  if (authBaseUrl) return authBaseUrl

  const preset = PROVIDER_PRESETS.find(p => p.value === providerKey)
  return String(preset?.base_url || '').trim().replace(/\/+$/, '')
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
    const seenUrls = new Set<string>()

    for (const [providerKey, entries] of Object.entries(pool)) {
      if (hiddenProviderKeys.has(providerKey)) continue
      if (!Array.isArray(entries) || entries.length === 0) continue
      const entry = entries.find(e => e.last_status !== 'exhausted') || entries[0]
      if (!entry?.base_url || !entry?.access_token) continue
      const baseUrl = entry.base_url.replace(/\/+$/, '')
      if (seenUrls.has(baseUrl)) continue
      seenUrls.add(baseUrl)
      endpoints.push({
        key: providerKey,
        label: entry.label || providerKey.replace(/^custom:/, '') || baseUrl,
        base_url: baseUrl,
        token: entry.access_token,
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
        const base_url = String(entry.base_url || '').trim().replace(/\/+$/, '')
        const model = String(entry.model || '').trim()
        if (!label || !base_url || !model) continue

        const poolKey = findCredentialPoolKeyByModel(pool, label, base_url) || normalizeCustomProviderKey(label)
        if (hiddenProviderKeys.has(poolKey) || existingProviders.has(poolKey)) continue

        groups.push({
          provider: poolKey,
          label,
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

    const primaryProvider = String(config.model?.provider || '').trim()
    const primaryModel = String(config.model?.default || '').trim()
    const primaryBaseUrl = String(config.model?.base_url || '').trim()
      || await resolveProviderBaseUrl(primaryProvider, auth, openClaw)

    const fallbackRaw = Array.isArray(config.fallback_providers) ? config.fallback_providers[0] : null
    const fallbackProvider = String(fallbackRaw?.provider || '').trim()
    const fallbackModel = String(fallbackRaw?.model || '').trim()
    const fallbackBaseUrl = String(fallbackRaw?.base_url || '').trim()
      || await resolveProviderBaseUrl(fallbackProvider, auth, openClaw)

    ctx.body = {
      primary: {
        provider: primaryProvider,
        model: primaryModel,
        base_url: primaryBaseUrl,
      },
      fallback: {
        provider: fallbackProvider,
        model: fallbackModel,
        base_url: fallbackBaseUrl,
      },
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// PUT /api/config/model-routing
fsRoutes.put('/api/config/model-routing', async (ctx) => {
  const { primary, fallback } = ctx.request.body as {
    primary?: ModelRoutingEntry
    fallback?: ModelRoutingEntry
  }

  if (!primary?.provider || !primary?.model) {
    ctx.status = 400
    ctx.body = { error: 'Missing primary provider or model' }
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
    config.model.base_url = primary.base_url
      || await resolveProviderBaseUrl(primary.provider, auth, openClaw)

    const extraFallbacks = Array.isArray(config.fallback_providers)
      ? (config.fallback_providers as any[]).slice(1)
      : []

    if (fallback?.provider && fallback?.model) {
      const nextFallback = {
        provider: fallback.provider,
        model: fallback.model,
      } as Record<string, any>

      const fallbackBaseUrl = fallback.base_url
        || await resolveProviderBaseUrl(fallback.provider, auth, openClaw)
      if (fallbackBaseUrl) {
        nextFallback.base_url = fallbackBaseUrl
      }

      config.fallback_providers = [nextFallback, ...extraFallbacks]
    } else {
      config.fallback_providers = extraFallbacks
    }

    await writeConfigYaml(config)
    ctx.body = { success: true }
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

    if (typeof config.model !== 'object' || config.model === null) {
      config.model = {}
    }

    if (!auth.credential_pool) {
      auth.credential_pool = {}
    }

    if (reqProvider?.startsWith('openclaw:')) {
      const openClaw = await loadOpenClawConfig()
      const providerId = reqProvider.slice('openclaw:'.length)
      const provider = openClaw?.models?.providers?.[providerId]
      const baseUrl = String(provider?.baseUrl || '').trim().replace(/\/+$/, '')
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
        entry && typeof entry === 'object' && String(entry.name || '').trim() === providerName,
      )

      if (existingCustom) {
        existingCustom.base_url = baseUrl
        existingCustom.api_key = apiKey
        existingCustom.model = defaultModel
      } else {
        config.custom_providers.push({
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
    }

    await writeConfigYaml(config)
    ctx.body = { success: true }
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
    const normalizedBaseUrl = base_url.trim().replace(/\/+$/, '')
    const normalizedApiKey = api_key.trim()
    const normalizedModel = model.trim()
    const poolKey = providerKey || normalizeCustomProviderKey(normalizedName)

    const existingCustomIndex = config.custom_providers.findIndex((entry: any) =>
      entry
      && typeof entry === 'object'
      && (
        String(entry.name || '').trim() === normalizedName
        || String(entry.base_url || '').trim().replace(/\/+$/, '') === normalizedBaseUrl
      ),
    )

    const nextCustomProvider = {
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

    if (poolKey.startsWith('openclaw:')) {
      const openClaw = await loadOpenClawConfig()
      const providerId = poolKey.slice('openclaw:'.length)
      const provider = openClaw?.models?.providers?.[providerId]

      if (!openClaw || !provider) {
        ctx.status = 404
        ctx.body = { error: `Provider "${poolKey}" not found` }
        return
      }

      provider.baseUrl = base_url
      provider.apiKey = api_key
      if (!Array.isArray(provider.models)) {
        provider.models = []
      }
      if (!provider.models.some(entry => String(entry?.id || '').trim() === model)) {
        provider.models.push({ id: model, name: model })
      }
      await saveOpenClawConfig(openClaw)

      auth.credential_pool[poolKey] = [{
        id: `${poolKey}-${Date.now()}`,
        label: (name || `OpenClaw ${providerId}`).trim(),
        base_url,
        access_token: api_key,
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
        entry.base_url = base_url
        entry.access_token = api_key
        if (name?.trim()) {
          entry.label = name.trim()
        }
      }
    }
    await saveAuthJson(auth)

    if (Array.isArray(config.custom_providers)) {
      const providerName = poolKey.startsWith('openclaw:')
        ? `OpenClaw ${poolKey.slice('openclaw:'.length)}`
        : (auth.credential_pool?.[poolKey]?.[0]?.label || '')

      for (const entry of config.custom_providers as any[]) {
        if (!entry || typeof entry !== 'object') continue
        const sameName = providerName && String(entry.name || '').trim() === providerName
        const sameBaseUrl = String(entry.base_url || '').trim().replace(/\/+$/, '') === base_url.replace(/\/+$/, '')
        if (sameName || sameBaseUrl) {
          if (name?.trim()) {
            entry.name = name.trim()
          }
          entry.base_url = base_url
          entry.api_key = api_key
          entry.model = model
        }
      }
    }

    if (String(config.model?.provider || '').trim() === poolKey) {
      if (typeof config.model !== 'object' || config.model === null) {
        config.model = {}
      }
      config.model.default = model
    }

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
          (entry: any) => String(entry?.name || '').trim() !== providerName,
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

    // Save base_url before deleting
    const deletedBaseUrl = auth.credential_pool[poolKey]?.[0]?.base_url

    // 1. Delete from auth.json
    delete auth.credential_pool[poolKey]
    await saveAuthJson(auth)

    // 2. Remove matching entry from config.yaml custom_providers
    if (deletedBaseUrl && Array.isArray(config.custom_providers)) {
      config.custom_providers = (config.custom_providers as any[]).filter(
        (entry: any) => entry.base_url !== deletedBaseUrl,
      )
      await writeConfigYaml(config)
    }

    // 3. If was the current provider, switch to first remaining
    if (isCurrent) {
      const remainingKeys = Object.keys(auth.credential_pool)
      if (remainingKeys.length > 0) {
        const fallback = remainingKeys[0]
        const fallbackEntry = auth.credential_pool[fallback]?.[0]
        const catalogModels = PROVIDER_MODEL_CATALOG[fallback] || []
        const fallbackModel = catalogModels[0] || fallbackEntry?.label || fallback

        const config2 = await readConfigYaml()
        if (typeof config2.model !== 'object' || config2.model === null) {
          config2.model = {}
        }
        config2.model.default = fallbackModel
        config2.model.provider = fallback
        await writeConfigYaml(config2)
      }
    }

    ctx.body = { success: true }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

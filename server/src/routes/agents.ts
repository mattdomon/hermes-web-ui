import Router from '@koa/router'
import { readFile, writeFile, mkdir } from 'fs/promises'
import { resolve } from 'path'
import { homedir } from 'os'
import { existsSync } from 'fs'
import YAML from 'js-yaml'

const agentsDir = resolve(homedir(), '.hermes/agents')

async function ensureAgentsDir() {
  if (!existsSync(agentsDir)) {
    await mkdir(agentsDir, { recursive: true })
  }
}

interface AgentConfig {
  id: string
  name: string
  description?: string
  model?: string
  provider?: string
  skills: string[]
  enabled: boolean
  status: 'running' | 'stopped' | 'starting' | 'stopping'
  created_at: number
  updated_at: number
  config: Record<string, any>
}

function getAgentPath(id: string) {
  return resolve(agentsDir, `${id}.yaml`)
}

async function loadAgent(id: string): Promise<AgentConfig | null> {
  const path = getAgentPath(id)
  if (!existsSync(path)) return null
  const raw = await readFile(path, 'utf-8')
  return (YAML.load(raw) as AgentConfig) || null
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
  return agents
}

async function saveAgent(agent: AgentConfig): Promise<void> {
  const yamlStr = YAML.dump(agent, {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  })
  await writeFile(getAgentPath(agent.id), yamlStr, 'utf-8')
}

function generateId(): string {
  return `agent_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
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

// POST /api/agents — create agent
agentsRoutes.post('/api/agents', async (ctx) => {
  const body = ctx.request.body as Record<string, any>
  const { name, description, model, provider, skills, enabled, config } = body

  if (!name) {
    ctx.status = 400
    ctx.body = { error: 'Name is required' }
    return
  }

  const now = Date.now()
  const agent: AgentConfig = {
    id: generateId(),
    name,
    description: description || '',
    model: model || '',
    provider: provider || '',
    skills: skills || [],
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
  const existing = await loadAgent(id)
  if (!existing) {
    ctx.status = 404
    ctx.body = { error: 'Agent not found' }
    return
  }

  const body = ctx.request.body as Record<string, any>
  const { name, description, model, provider, skills, enabled, config } = body

  const updated: AgentConfig = {
    ...existing,
    name: name !== undefined ? name : existing.name,
    description: description !== undefined ? description : existing.description,
    model: model !== undefined ? model : existing.model,
    provider: provider !== undefined ? provider : existing.provider,
    skills: skills !== undefined ? skills : existing.skills,
    enabled: enabled !== undefined ? enabled : existing.enabled,
    config: config !== undefined ? { ...existing.config, ...config } : existing.config,
    updated_at: Date.now(),
  }

  await saveAgent(updated)
  ctx.body = updated
})

// DELETE /api/agents/:id — delete agent
agentsRoutes.delete('/api/agents/:id', async (ctx) => {
  const { id } = ctx.params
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

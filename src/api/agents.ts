import { request } from './client'

export interface AgentInfo {
  id: string
  name: string
  description?: string
  model?: string
  provider?: string
  skills: string[]
  enabled: boolean
  status: 'running' | 'stopped' | 'starting' | 'stopping'
  created_at?: number
  updated_at?: number
  config?: Record<string, any>
}

export interface AgentsListResponse {
  agents: AgentInfo[]
}

export interface CreateAgentRequest {
  name: string
  description?: string
  model?: string
  provider?: string
  skills?: string[]
  enabled?: boolean
  config?: Record<string, any>
}

export interface UpdateAgentRequest {
  name?: string
  description?: string
  model?: string
  provider?: string
  skills?: string[]
  enabled?: boolean
  config?: Record<string, any>
}

export async function fetchAgents(): Promise<AgentInfo[]> {
  const res = await request<AgentsListResponse>('/api/agents')
  return res.agents
}

export async function fetchAgent(id: string): Promise<AgentInfo> {
  return request<AgentInfo>(`/api/agents/${id}`)
}

export async function createAgent(data: CreateAgentRequest): Promise<AgentInfo> {
  return request<AgentInfo>('/api/agents', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function updateAgent(id: string, data: UpdateAgentRequest): Promise<AgentInfo> {
  return request<AgentInfo>(`/api/agents/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function deleteAgent(id: string): Promise<void> {
  await request(`/api/agents/${id}`, {
    method: 'DELETE',
  })
}

export async function startAgent(id: string): Promise<void> {
  await request(`/api/agents/${id}/start`, {
    method: 'POST',
  })
}

export async function stopAgent(id: string): Promise<void> {
  await request(`/api/agents/${id}/stop`, {
    method: 'POST',
  })
}

export async function restartAgent(id: string): Promise<void> {
  await request(`/api/agents/${id}/restart`, {
    method: 'POST',
  })
}

export async function getAgentLogs(id: string, lines: number = 100): Promise<{ logs: string; truncated: boolean; total_lines: number }> {
  return request<{ logs: string; truncated: boolean; total_lines: number }>(`/api/agents/${id}/logs?lines=${lines}`)
}

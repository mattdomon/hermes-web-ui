import { request } from './client'

export interface AgentPlatformConfig {
  credentials?: Record<string, any>
  settings?: Record<string, any>
}

export interface AgentInfo {
  id: string
  name: string
  description?: string
  category?: string
  model?: string
  provider?: string
  system?: string
  workspace?: string
  emoji?: string
  skills: string[]
  enabled: boolean
  status: 'running' | 'stopped' | 'starting' | 'stopping'
  created_at?: number
  updated_at?: number
  config?: Record<string, any>
  tools?: string[]
  channel_bindings?: Record<string, string[]>
  platform_configs?: Record<string, AgentPlatformConfig>
  profile?: AgentProfile
  readOnly?: boolean
}

export interface AgentResource {
  key: string
  label: string
  type: 'file' | 'directory'
  path: string
  exists: boolean
  preview?: string
  item_count?: number
  items?: string[]
}

export interface AgentProfile {
  source: 'openclaw' | 'hermes' | 'custom'
  workspace_path?: string
  source_root?: string
  memory_paths: string[]
  skill_bindings: string[]
  tools: string[]
  resources: AgentResource[]
}

export interface AgentEditorSection {
  key: 'system' | 'soul' | 'identity' | 'agents' | 'memory'
  label: string
  path?: string
  content: string
  editable: boolean
  mtime?: number | null
}

export interface AgentsListResponse {
  agents: AgentInfo[]
}

export interface CreateAgentRequest {
  name: string
  description?: string
  category?: string
  model?: string
  provider?: string
  skills?: string[]
  enabled?: boolean
  channel_bindings?: Record<string, string[]>
  platform_configs?: Record<string, AgentPlatformConfig>
  config?: Record<string, any>
}

export interface UpdateAgentRequest {
  name?: string
  description?: string
  category?: string
  model?: string
  provider?: string
  skills?: string[]
  enabled?: boolean
  channel_bindings?: Record<string, string[]>
  platform_configs?: Record<string, AgentPlatformConfig>
  config?: Record<string, any>
}

export interface ChannelOptionGroup {
  platform: string
  label: string
  channels: Array<{
    label: string
    value: string
    source: string
  }>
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

export async function fetchAgentEditorSections(id: string): Promise<AgentEditorSection[]> {
  const res = await request<{ sections: AgentEditorSection[] }>(`/api/agents/${id}/editor-sections`)
  return res.sections
}

export async function saveAgentEditorSection(id: string, sectionKey: AgentEditorSection['key'], content: string): Promise<{ section: AgentEditorSection; agent: AgentInfo }> {
  return request<{ section: AgentEditorSection; agent: AgentInfo }>(`/api/agents/${id}/editor-sections/${sectionKey}`, {
    method: 'PUT',
    body: JSON.stringify({ content }),
  })
}

export async function fetchAgentChannelOptions(agentId?: string): Promise<ChannelOptionGroup[]> {
  const query = agentId ? `?agentId=${encodeURIComponent(agentId)}` : ''
  const res = await request<{ groups: ChannelOptionGroup[] }>(`/api/agents/channel-options${query}`)
  return res.groups
}

export async function saveAgentChannelBindings(id: string, channelBindings: Record<string, string[]>): Promise<AgentInfo> {
  return request<AgentInfo>(`/api/agents/${id}/channel-bindings`, {
    method: 'PUT',
    body: JSON.stringify({ channel_bindings: channelBindings }),
  })
}

export async function fetchAgentPlatformConfigs(id: string): Promise<Record<string, AgentPlatformConfig>> {
  const res = await request<{ platform_configs: Record<string, AgentPlatformConfig> }>(`/api/agents/${id}/platform-configs`)
  return res.platform_configs
}

export async function saveAgentPlatformConfig(id: string, platform: string, data: AgentPlatformConfig): Promise<{ platform_configs: Record<string, AgentPlatformConfig>; platform_config: AgentPlatformConfig }> {
  return request<{ platform_configs: Record<string, AgentPlatformConfig>; platform_config: AgentPlatformConfig }>(`/api/agents/${id}/platform-configs/${platform}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export interface AgentWeixinQrCode {
  qrcode: string
  qrcode_url: string
}

export interface AgentWeixinQrStatus {
  status: 'wait' | 'scaned' | 'scaned_but_redirect' | 'expired' | 'confirmed'
  account_id?: string
  token?: string
  base_url?: string
}

export async function fetchAgentWeixinQrCode(agentId: string): Promise<AgentWeixinQrCode> {
  return request<AgentWeixinQrCode>(`/api/agents/${agentId}/weixin/qrcode`)
}

export async function pollAgentWeixinQrStatus(agentId: string, qrcode: string): Promise<AgentWeixinQrStatus> {
  return request<AgentWeixinQrStatus>(`/api/agents/${agentId}/weixin/qrcode/status?qrcode=${encodeURIComponent(qrcode)}`)
}

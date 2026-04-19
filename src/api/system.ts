import { request } from './client'

export interface HealthResponse {
  status: string
  version?: string
}

export interface GatewayStartResponse {
  success: boolean
  alreadyRunning?: boolean
  mode?: 'already-running' | 'service' | 'background'
  output?: string
  pid?: number | null
}

export interface Model {
  id: string
  object: string
  owned_by: string
}

export interface ModelsResponse {
  object: string
  data: Model[]
}

// Config-based model types
export interface ModelInfo {
  id: string
  label: string
}

export interface ModelGroup {
  provider: string
  models: ModelInfo[]
}

export interface ConfigModelsResponse {
  default: string
  groups: ModelGroup[]
}

export interface AvailableModelGroup {
  provider: string   // credential pool key (e.g. "zai", "custom:subrouter.ai")
  label: string      // display name (e.g. "zai", "subrouter.ai")
  base_url: string
  models: string[]
}

export interface AvailableModelsResponse {
  default: string
  provider?: string
  groups: AvailableModelGroup[]
}

export interface ModelConfigSaveResponse {
  success: boolean
  default: string
  provider: string
  base_url: string
}

export interface CustomProvider {
  name: string
  base_url: string
  api_key: string
  model: string
  providerKey?: string | null
}

export interface AddCustomProviderResponse {
  success: boolean
  provider: string
}

export interface ProviderConfig {
  provider: string
  label: string
  name: string
  base_url: string
  api_key: string
  model: string
  models: string[]
}

export interface ProviderTestResponse {
  ok: boolean
  models: string[]
  count: number
  modelFound: boolean
}

export interface ModelRoutingEntry {
  provider: string
  provider_label?: string
  model: string
  base_url?: string
}

export type ReasoningEffort = '' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

export interface ModelRoutingResponse {
  primary: ModelRoutingEntry
  fallback: ModelRoutingEntry
  reasoning_effort: ReasoningEffort
}

export async function checkHealth(): Promise<HealthResponse> {
  return request<HealthResponse>('/health')
}

export async function startGatewayServer(): Promise<GatewayStartResponse> {
  return request<GatewayStartResponse>('/api/system/gateway/start', {
    method: 'POST',
  })
}

export async function fetchModels(): Promise<ModelsResponse> {
  return request<ModelsResponse>('/v1/models')
}

export async function fetchConfigModels(): Promise<ConfigModelsResponse> {
  return request<ConfigModelsResponse>('/api/config/models')
}

export async function fetchAvailableModels(): Promise<AvailableModelsResponse> {
  return request<AvailableModelsResponse>('/api/available-models')
}

export async function updateDefaultModel(data: {
  default: string
  provider?: string
  base_url?: string
  api_key?: string
}): Promise<ModelConfigSaveResponse> {
  return request<ModelConfigSaveResponse>('/api/config/model', {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function addCustomProvider(data: CustomProvider): Promise<AddCustomProviderResponse> {
  return request<AddCustomProviderResponse>('/api/config/providers', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function removeCustomProvider(name: string): Promise<void> {
  await request(`/api/config/providers/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  })
}

export async function fetchProviderConfig(name: string): Promise<ProviderConfig> {
  return request<ProviderConfig>(`/api/config/providers/${encodeURIComponent(name)}`)
}

export async function updateProviderConfig(name: string, data: {
  name: string
  base_url: string
  api_key: string
  model: string
}): Promise<void> {
  await request(`/api/config/providers/${encodeURIComponent(name)}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function testProviderConfig(data: {
  base_url: string
  api_key: string
  model?: string
  models?: string[]
}): Promise<ProviderTestResponse> {
  return request<ProviderTestResponse>('/api/config/providers/test', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function testStoredProvider(name: string): Promise<ProviderTestResponse> {
  return request<ProviderTestResponse>(`/api/config/providers/${encodeURIComponent(name)}/test`, {
    method: 'POST',
  })
}

export async function fetchModelRouting(): Promise<ModelRoutingResponse> {
  return request<ModelRoutingResponse>('/api/config/model-routing')
}

export async function updateModelRouting(data: ModelRoutingResponse): Promise<ModelRoutingResponse> {
  return request<ModelRoutingResponse>('/api/config/model-routing', {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

import { request } from './client'

// ─── Types ────────────────────────────────────────────────────────────

export interface TeamMember {
  id: string
  name: string
  agentId: string
  status: 'stopped' | 'running'
}

export interface Task {
  id: string
  title: string
  description: string
  owner?: string
  status: 'todo' | 'in-progress' | 'done'
  blockedBy: string[]
  runtime?: {
    mode: 'task-runner'
    windowName: string
    launchedAt: number
    worktree: boolean
  }
  result?: TaskResult
  createdAt: number
  updatedAt: number
}

export interface TaskArtifact {
  path: string
  name: string
  kind: 'image' | 'video' | 'audio' | 'document' | 'text' | 'other'
  size: number
  modifiedAt: number
  previewText?: string
}

export interface TaskResult {
  output: string
  status: string
  updatedAt: number
  workspacePath?: string
  worktreePath?: string
  awaitingInput?: boolean
  checkpointPending?: boolean
  artifacts: TaskArtifact[]
}

export interface Team {
  id: string
  name: string
  description: string
  source?: 'manual' | 'clawteam'
  sourcePath?: string
  members: TeamMember[]
  tasks: Task[]
  createdAt: number
  updatedAt: number
}

export interface ClawTeamTemplateMember {
  role: string
  suggestedAgentId?: string
  suggestedAgentName?: string
}

export interface ClawTeamTemplateTask {
  title: string
  description: string
  owner?: string
  blockedBy: string[]
}

export interface ClawTeamTemplate {
  id: string
  name: string
  description: string
  sourcePath: string
  sourceAgent?: string
  members: ClawTeamTemplateMember[]
  tasks: ClawTeamTemplateTask[]
}

export interface BoardData {
  team: Team
  memberOutputs: Record<string, { output: string; status: string }>
  taskOutputs: Array<{
    taskId: string
    title: string
    owner?: string
    windowName: string
    output: string
    status: string
    mode: 'task-runner'
    worktree: boolean
    live: boolean
    workspacePath?: string
    worktreePath?: string
    awaitingInput?: boolean
    checkpointPending?: boolean
    artifacts: TaskArtifact[]
  }>
  sessionExists: boolean
  windows: string[]
}

export interface AvailableAgent {
  id: string
  name: string
  description: string
  category?: string
  provider?: string
  model?: string
}

// ─── API Functions ────────────────────────────────────────────────────

export async function fetchTeams(): Promise<Team[]> {
  const res = await request<{ teams: Team[] }>('/api/teams')
  return res.teams
}

export async function fetchTeam(id: string): Promise<Team> {
  return request<Team>(`/api/teams/${id}`)
}

export async function createTeam(name: string, description?: string): Promise<Team> {
  return request<Team>('/api/teams', {
    method: 'POST',
    body: JSON.stringify({ name, description }),
  })
}

export async function updateTeam(id: string, data: { name?: string; description?: string }): Promise<Team> {
  return request<Team>(`/api/teams/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function deleteTeam(id: string): Promise<void> {
  await request(`/api/teams/${id}`, {
    method: 'DELETE',
  })
}

export async function addMember(teamId: string, agentId: string, name: string): Promise<Team> {
  return request<Team>(`/api/teams/${teamId}/members`, {
    method: 'POST',
    body: JSON.stringify({ agentId, name }),
  })
}

export async function removeMember(teamId: string, name: string): Promise<Team> {
  return request<Team>(`/api/teams/${teamId}/members/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  })
}

export async function spawnTeam(teamId: string): Promise<Team> {
  return request<Team>(`/api/teams/${teamId}/spawn`, {
    method: 'POST',
  })
}

export async function killTeam(teamId: string): Promise<Team> {
  return request<Team>(`/api/teams/${teamId}/kill`, {
    method: 'POST',
  })
}

export async function createTask(teamId: string, data: { title: string; description?: string; owner?: string; blockedBy?: string[] }): Promise<Task> {
  return request<Task>(`/api/teams/${teamId}/tasks`, {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function updateTask(teamId: string, taskId: string, data: { title?: string; description?: string; owner?: string; status?: 'todo' | 'in-progress' | 'done'; blockedBy?: string[] }): Promise<Task> {
  return request<Task>(`/api/teams/${teamId}/tasks/${taskId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function deleteTask(teamId: string, taskId: string): Promise<void> {
  await request(`/api/teams/${teamId}/tasks/${taskId}`, {
    method: 'DELETE',
  })
}

export async function dispatchTask(teamId: string, taskId: string): Promise<{
  success: boolean
  memberName: string
  dispatched: boolean
  mode: 'task-runner'
  windowName: string
  sessionCreated: boolean
  worktreeEnabled: boolean
  agentId: string
}> {
  return request<{
    success: boolean
    memberName: string
    dispatched: boolean
    mode: 'task-runner'
    windowName: string
    sessionCreated: boolean
    worktreeEnabled: boolean
    agentId: string
  }>(`/api/teams/${teamId}/tasks/${taskId}/dispatch`, {
    method: 'POST',
  })
}

export async function getBoardData(teamId: string): Promise<BoardData> {
  return request<BoardData>(`/api/teams/${teamId}/board`)
}

export async function sendTaskMessage(teamId: string, taskId: string, message: string): Promise<{ success: boolean }> {
  return request<{ success: boolean }>(`/api/teams/${teamId}/tasks/${taskId}/message`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  })
}

export async function fetchAvailableAgents(): Promise<AvailableAgent[]> {
  const res = await request<{ agents: AvailableAgent[] }>('/api/team-agents/list')
  return res.agents
}

export async function fetchClawTeamTemplates(): Promise<ClawTeamTemplate[]> {
  const res = await request<{ templates: ClawTeamTemplate[] }>('/api/teams/clawteam/templates')
  return res.templates
}

export async function importClawTeamTemplate(data: {
  templateId: string
  teamName: string
  mappings: Record<string, string>
}): Promise<Team> {
  return request<Team>('/api/teams/import-clawteam', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

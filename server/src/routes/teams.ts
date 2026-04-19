import Router from '@koa/router'
import { readFile, writeFile, mkdir, readdir, unlink, stat } from 'fs/promises'
import { createReadStream, existsSync } from 'fs'
import { resolve, join, basename, extname, dirname } from 'path'
import { homedir } from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import YAML from 'js-yaml'
import send from 'koa-send'

const execFileAsync = promisify(execFile)

const teamsDir = resolve(homedir(), '.hermes/teams')
const hermesAgentsDir = resolve(homedir(), '.hermes/agents')
const openClawAgentsDir = resolve(homedir(), '.openclaw/agents')
const hermesConfigPath = resolve(homedir(), '.hermes', 'config.yaml')
const HERMES_MAIN_AGENT_ID = 'hermes-main'
const AUTO_TASK_OWNER = '自动执行'
const TASK_TEXT_PREVIEW_LIMIT = 2400
const TASK_ARTIFACT_LIMIT = 8
const TASK_RECENT_SCAN_LIMIT = 40
const TASK_RECENT_SCAN_DEPTH = 3
const CLI_SUPPORTED_PROVIDERS = new Set([
  'auto',
  'openrouter',
  'nous',
  'openai-codex',
  'copilot-acp',
  'copilot',
  'anthropic',
  'gemini',
  'huggingface',
  'zai',
  'kimi-coding',
  'kimi-coding-cn',
  'minimax',
  'minimax-cn',
  'kilocode',
  'xiaomi',
  'arcee',
])
const TEXT_ARTIFACT_EXTENSIONS = new Set(['.md', '.txt', '.json', '.csv', '.tsv', '.yaml', '.yml', '.html', '.log'])
const IMAGE_ARTIFACT_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif'])
const VIDEO_ARTIFACT_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.m4v'])
const AUDIO_ARTIFACT_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg'])
const DOCUMENT_ARTIFACT_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.ppt',
  '.pptx',
  '.xls',
  '.xlsx',
])
const TASK_SCAN_SKIP_DIRS = new Set([
  '.git',
  '.idea',
  '.vscode',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo',
  '__pycache__',
  '.venv',
  'venv',
])

async function ensureTeamsDir() {
  if (!existsSync(teamsDir)) {
    await mkdir(teamsDir, { recursive: true })
  }
}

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

interface ClawTeamTemplateMember {
  role: string
  suggestedAgentId?: string
}

interface ClawTeamTemplateTask {
  title: string
  description: string
  owner?: string
  blockedBy: string[]
}

interface ClawTeamTemplate {
  id: string
  name: string
  description: string
  sourcePath: string
  sourceAgent?: string
  members: ClawTeamTemplateMember[]
  tasks: ClawTeamTemplateTask[]
}

interface TaskArtifact {
  path: string
  name: string
  kind: 'image' | 'video' | 'audio' | 'document' | 'text' | 'other'
  size: number
  modifiedAt: number
  previewText?: string
}

interface TaskResult {
  output: string
  status: string
  updatedAt: number
  workspacePath?: string
  worktreePath?: string
  awaitingInput?: boolean
  checkpointPending?: boolean
  artifacts: TaskArtifact[]
}

// ─── Helpers ─────────────────────────────────────────────────────────

function getTeamPath(id: string) {
  return resolve(teamsDir, `${id}.json`)
}

function generateId(): string {
  return `team_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

function generateTaskId(): string {
  return `task_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

async function loadTeam(id: string): Promise<Team | null> {
  const path = getTeamPath(id)
  if (!existsSync(path)) return null
  const raw = await readFile(path, 'utf-8')
  return JSON.parse(raw) as Team
}

async function loadAllTeams(): Promise<Team[]> {
  await ensureTeamsDir()
  const files = await readdir(teamsDir)
  const teams: Team[] = []
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const id = file.replace('.json', '')
    const team = await loadTeam(id)
    if (team) teams.push(team)
  }
  return teams
}

async function saveTeam(team: Team): Promise<void> {
  await ensureTeamsDir()
  await writeFile(getTeamPath(team.id), JSON.stringify(team, null, 2), 'utf-8')
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function humanizeRole(role: string): string {
  return role
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, ch => ch.toUpperCase())
}

function guessAgentForRole(role: string): string | undefined {
  const normalized = role.toLowerCase()
  if (/(architect|backend|frontend|developer|dev|tester|leader|review|架构|后端|前端|开发|测试|负责人|评审|代码)/.test(normalized)) return 'hc-coding'
  if (/(trend|research|news|intel|热点|研究|新闻|情报|汇总|收集)/.test(normalized)) return 'hc-trending'
  if (/(xbox|game|analyst|analysis|pricing|游戏|礼品卡|折扣|价格|分析|xgp)/.test(normalized)) return 'hcxbox'
  if (/(model|config|ops|模型|配置|运维)/.test(normalized)) return 'hc-model'
  if (/(account|finance|bookkeep|会计|财务|记账|报销)/.test(normalized)) return 'hc-accounting'
  return undefined
}

async function loadAgentNameMap(): Promise<Record<string, string>> {
  const map: Record<string, string> = {}
  if (!existsSync(hermesAgentsDir)) return map
  const files = await readdir(hermesAgentsDir)
  const yaml = await import('js-yaml')
  for (const file of files) {
    if (!file.endsWith('.yaml')) continue
    try {
      const id = file.replace(/\.yaml$/, '')
      const raw = await readFile(resolve(hermesAgentsDir, file), 'utf-8')
      const parsed = (yaml.load(raw) as Record<string, any>) || {}
      map[id] = String(parsed.name || id)
    } catch {
      // ignore malformed agent
    }
  }
  map['hermes-main'] = 'Hermes Main'
  return map
}

function extractBlockedByRefs(rawValue: string): string[] {
  if (!rawValue) return []
  return rawValue
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
}

function resolveBlockedByTaskIds(refs: string[], sourceTasks: ClawTeamTemplateTask[], importedTasks: Task[]): string[] {
  const ids = new Set<string>()

  for (const ref of refs) {
    const roleMatch = ref.match(/^<([a-zA-Z0-9_-]+)-task-id>$/)
    if (roleMatch) {
      const ownerRole = roleMatch[1]
      const matchIndex = sourceTasks.findIndex(task => task.owner === ownerRole)
      if (matchIndex >= 0) ids.add(importedTasks[matchIndex].id)
      continue
    }

    const taskMatch = sourceTasks.find((task, index) => {
      return task.title === ref || importedTasks[index].id === ref
    })
    if (!taskMatch) continue

    const matchIndex = sourceTasks.indexOf(taskMatch)
    if (matchIndex >= 0) ids.add(importedTasks[matchIndex].id)
  }

  return Array.from(ids)
}

function parseClawTeamWorkflow(content: string, sourcePath: string): ClawTeamTemplate[] {
  const lines = content.split('\n')
  const templates = new Map<string, ClawTeamTemplate>()

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line.includes('clawteam')) continue

    const teamMatch = line.match(/clawteam\s+team\s+spawn-team\s+([^\s]+)(?:\s+-d\s+"([^"]*)")?(?:\s+-n\s+([^\s]+))?/)
    if (teamMatch) {
      const [, name, description = '', leader] = teamMatch
      const key = slugify(name)
      templates.set(key, {
        id: key,
        name,
        description: description || `${name} 团队`,
        sourcePath,
        sourceAgent: sourcePath.split('/').slice(-3, -2)[0],
        members: leader ? [{ role: leader, suggestedAgentId: guessAgentForRole(leader) }] : [],
        tasks: [],
      })
      continue
    }

    const taskMatch = line.match(/clawteam\s+task\s+create\s+([^\s]+)\s+"([^"]+)"(?:\s+-o\s+([^\s]+))?(?:.*--blocked-by\s+([^\s]+))?/)
    if (taskMatch) {
      const [, teamName, title, owner = '', blockedBy = ''] = taskMatch
      const key = slugify(teamName)
      const template = templates.get(key) || {
        id: key,
        name: teamName,
        description: `${teamName} 团队`,
        sourcePath,
        sourceAgent: sourcePath.split('/').slice(-3, -2)[0],
        members: [],
        tasks: [],
      }
      if (owner && !template.members.some(member => member.role === owner)) {
        template.members.push({ role: owner, suggestedAgentId: guessAgentForRole(owner) })
      }
      template.tasks.push({
        title,
        description: owner ? `建议负责人：${humanizeRole(owner)}` : '',
        owner: owner || undefined,
        blockedBy: extractBlockedByRefs(blockedBy),
      })
      templates.set(key, template)
      continue
    }

    const spawnMatch = line.match(/clawteam\s+spawn(?:\s+\S+)?\s+-t\s+([^\s]+)\s+-n\s+([^\s]+)(?:\s+--task\s+"([^"]+)")?/)
    if (spawnMatch) {
      const [, teamName, role, taskText = ''] = spawnMatch
      const key = slugify(teamName)
      const template = templates.get(key) || {
        id: key,
        name: teamName,
        description: `${teamName} 团队`,
        sourcePath,
        sourceAgent: sourcePath.split('/').slice(-3, -2)[0],
        members: [],
        tasks: [],
      }
      if (!template.members.some(member => member.role === role)) {
        template.members.push({ role, suggestedAgentId: guessAgentForRole(role) })
      }
      if (taskText && !template.tasks.some(task => task.title === taskText)) {
        template.tasks.push({
          title: taskText,
          description: `建议负责人：${humanizeRole(role)}`,
          owner: role,
          blockedBy: [],
        })
      }
      templates.set(key, template)
    }
  }

  return Array.from(templates.values())
    .map(template => ({
      ...template,
      members: template.members.sort((a: ClawTeamTemplateMember, b: ClawTeamTemplateMember) => a.role.localeCompare(b.role)),
      tasks: template.tasks.map((task: ClawTeamTemplateTask) => ({
        ...task,
        description: task.description || (task.owner ? `建议负责人：${humanizeRole(task.owner)}` : ''),
      })),
    }))
    .filter(template => template.members.length > 0 || template.tasks.length > 0)
}

async function discoverClawTeamTemplates(): Promise<ClawTeamTemplate[]> {
  if (!existsSync(openClawAgentsDir)) return []
  const agentDirs = await readdir(openClawAgentsDir)
  const templates: ClawTeamTemplate[] = []

  for (const agentDir of agentDirs) {
    const workflowPath = join(openClawAgentsDir, agentDir, 'workspace', 'clawteam-workflow.md')
    if (!existsSync(workflowPath)) continue
    try {
      const content = await readFile(workflowPath, 'utf-8')
      templates.push(...parseClawTeamWorkflow(content, workflowPath))
    } catch {
      // ignore unreadable workflow files
    }
  }

  const deduped = new Map<string, ClawTeamTemplate>()
  for (const template of templates) {
    deduped.set(template.id, template)
  }
  return Array.from(deduped.values())
}

// ─── tmux Helpers ─────────────────────────────────────────────────────

async function runTmux(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('tmux', args)
}

async function ensureTmuxAvailable(): Promise<void> {
  try {
    await runTmux(['-V'])
  } catch {
    throw new Error('tmux is not installed. Install tmux first to use team runtime features.')
  }
}

async function tmuxSessionExists(sessionName: string): Promise<boolean> {
  const safeSession = sanitizeTmuxName(sessionName)
  try {
    await runTmux(['has-session', '-t', safeSession])
    return true
  } catch {
    return false
  }
}

function sanitizeTmuxName(name: string): string {
  // Remove any characters that tmux might interpret specially
  return name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0,  200)
}

function normalizeShellValue(value: unknown): string {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim()
}

function shellQuote(value: unknown): string {
  const normalized = normalizeShellValue(value)
  return `'${normalized.replace(/'/g, "'\\''")}'`
}

function shellEnvAssign(name: string, value: unknown): string {
  return `${name}=${shellQuote(value)}`
}

function resolveWorkspacePath(value: unknown): string {
  const workspace = normalizeShellValue(value)
  if (!workspace || workspace === '~') return homedir()
  if (workspace.startsWith('~/')) return resolve(homedir(), workspace.slice(2))
  return resolve(workspace)
}

async function workspaceSupportsWorktree(workspacePath: string): Promise<boolean> {
  if (!workspacePath || !existsSync(workspacePath)) return false
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'rev-parse', '--is-inside-work-tree'], {
      timeout: 5000,
    })
    return stdout.trim() === 'true'
  } catch {
    return false
  }
}

function inferArtifactKind(filePath: string): TaskArtifact['kind'] {
  const ext = extname(filePath).toLowerCase()
  if (IMAGE_ARTIFACT_EXTENSIONS.has(ext)) return 'image'
  if (VIDEO_ARTIFACT_EXTENSIONS.has(ext)) return 'video'
  if (AUDIO_ARTIFACT_EXTENSIONS.has(ext)) return 'audio'
  if (DOCUMENT_ARTIFACT_EXTENSIONS.has(ext)) return 'document'
  if (TEXT_ARTIFACT_EXTENSIONS.has(ext)) return 'text'
  return 'other'
}

function isAllowedArtifactPath(filePath: string): boolean {
  const resolvedPath = resolve(filePath)
  return (
    resolvedPath.startsWith(homedir()) ||
    resolvedPath.startsWith(resolve(process.cwd())) ||
    resolvedPath.startsWith('/tmp/')
  )
}

function dedupeStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)))
}

function extractWorktreePath(output: string): string | undefined {
  const match = output.match(/Worktree created:\s+([^\n]+)/i)
  return match?.[1] ? resolve(match[1].trim()) : undefined
}

function extractAbsolutePathCandidates(output: string): string[] {
  const matches = output.match(/(?:~\/|\/)[^\s"'`<>|)]+/g) || []
  return dedupeStrings(
    matches
      .map(match => resolveWorkspacePath(match))
      .filter(candidate => isAllowedArtifactPath(candidate)),
  )
}

function runtimeOutputTail(output: string): string {
  const markers = [
    'Initializing agent...',
    '────────────────────────────────────────',
  ]

  let start = 0
  for (const marker of markers) {
    const index = output.lastIndexOf(marker)
    if (index !== -1) {
      start = Math.max(start, index + marker.length)
    }
  }

  return output.slice(start).slice(-4000)
}

function detectAwaitingInput(output: string): boolean {
  const tail = runtimeOutputTail(output)
  return /Enter value for .*?:\s*$/im.test(tail)
    || /(?:请回复|请输入|等待你的确认|等待回复|wait for (?:your )?(?:reply|input)|awaiting input)/i.test(tail)
}

function detectCheckpointPending(output: string): boolean {
  const tail = runtimeOutputTail(output)
  return /(?:检查点|checkpoint)/i.test(tail)
    && /(?:继续|确认|review|check|下一步|approve)/i.test(tail)
}

async function readArtifactPreview(filePath: string, size: number): Promise<string | undefined> {
  if (inferArtifactKind(filePath) !== 'text' || size > 200_000) {
    return undefined
  }

  try {
    const content = await readFile(filePath, 'utf-8')
    return content.slice(0, TASK_TEXT_PREVIEW_LIMIT)
  } catch {
    return undefined
  }
}

async function toTaskArtifact(filePath: string, launchedAt: number): Promise<TaskArtifact | null> {
  if (!isAllowedArtifactPath(filePath)) return null

  try {
    const fileStat = await stat(filePath)
    if (!fileStat.isFile()) return null
    if (fileStat.mtimeMs < launchedAt - 10_000) return null

    const size = fileStat.size
    return {
      path: resolve(filePath),
      name: basename(filePath),
      kind: inferArtifactKind(filePath),
      size,
      modifiedAt: fileStat.mtimeMs,
      previewText: await readArtifactPreview(filePath, size),
    }
  } catch {
    return null
  }
}

async function collectGitChangedFiles(workspacePath: string, launchedAt: number): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'status', '--short', '--untracked-files=all'], {
      timeout: 5000,
    })
    const candidates = stdout
      .split('\n')
      .map(line => line.slice(3).trim())
      .filter(Boolean)
      .map(line => line.includes(' -> ') ? line.split(' -> ').pop() || '' : line)
      .map(file => resolve(workspacePath, file))

    const valid: string[] = []
    for (const candidate of candidates) {
      const artifact = await toTaskArtifact(candidate, launchedAt)
      if (artifact) {
        valid.push(artifact.path)
      }
      if (valid.length >= TASK_RECENT_SCAN_LIMIT) break
    }
    return valid
  } catch {
    return []
  }
}

async function collectRecentFiles(
  dir: string,
  launchedAt: number,
  depth: number = TASK_RECENT_SCAN_DEPTH,
  bucket: string[] = [],
): Promise<string[]> {
  if (depth < 0 || bucket.length >= TASK_RECENT_SCAN_LIMIT) return bucket

  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return bucket
  }

  for (const entry of entries) {
    if (bucket.length >= TASK_RECENT_SCAN_LIMIT) break
    const fullPath = resolve(dir, entry.name)

    if (entry.isDirectory()) {
      if (TASK_SCAN_SKIP_DIRS.has(entry.name)) continue
      await collectRecentFiles(fullPath, launchedAt, depth - 1, bucket)
      continue
    }

    const artifact = await toTaskArtifact(fullPath, launchedAt)
    if (artifact) {
      bucket.push(artifact.path)
    }
  }

  return bucket
}

async function resolveTaskWorkspace(task: Task, team: Team, output: string): Promise<{
  workspacePath?: string
  worktreePath?: string
}> {
  const worktreePath = extractWorktreePath(output)
  if (worktreePath) {
    return { workspacePath: worktreePath, worktreePath }
  }

  const member = task.owner ? team.members.find(item => item.name === task.owner) : undefined
  const runner = await resolveTaskRunnerAgent(task, member)
  const workspacePath = resolveWorkspacePath(runner.launchConfig.workspace || process.env.HOME || homedir())
  return { workspacePath }
}

async function collectTaskArtifacts(
  task: Task,
  output: string,
  workspacePath?: string,
): Promise<TaskArtifact[]> {
  const launchedAt = task.runtime?.launchedAt || task.result?.updatedAt || task.updatedAt
  const candidates = extractAbsolutePathCandidates(output)

  if (workspacePath && existsSync(workspacePath)) {
    const gitChanged = await collectGitChangedFiles(workspacePath, launchedAt)
    candidates.push(...gitChanged)

    const preferredDirs = [
      resolve(workspacePath, 'team_outputs', task.id),
      resolve(workspacePath, 'team_outputs'),
      resolve(workspacePath, 'outputs'),
      resolve(workspacePath, 'artifacts'),
      resolve(workspacePath, 'results'),
    ].filter(path => existsSync(path))

    for (const dir of preferredDirs) {
      const recent = await collectRecentFiles(dir, launchedAt)
      candidates.push(...recent)
    }
  }

  const artifacts = await Promise.all(
    dedupeStrings(candidates)
      .slice(0, TASK_RECENT_SCAN_LIMIT)
      .map(candidate => toTaskArtifact(candidate, launchedAt)),
  )

  return artifacts
    .filter((artifact): artifact is TaskArtifact => Boolean(artifact))
    .sort((a, b) => b.modifiedAt - a.modifiedAt)
    .slice(0, TASK_ARTIFACT_LIMIT)
}

async function buildTaskResult(task: Task, team: Team, output: string, status: string): Promise<TaskResult> {
  const { workspacePath, worktreePath } = await resolveTaskWorkspace(task, team, output)
  return {
    output,
    status,
    updatedAt: Date.now(),
    workspacePath,
    worktreePath,
    awaitingInput: detectAwaitingInput(output),
    checkpointPending: detectCheckpointPending(output),
    artifacts: await collectTaskArtifacts(task, output, workspacePath),
  }
}

function taskResultSignature(result: TaskResult | undefined): string {
  if (!result) return ''
  const { updatedAt, ...rest } = result
  return JSON.stringify(rest)
}

function supportsCliProvider(value: unknown): boolean {
  return CLI_SUPPORTED_PROVIDERS.has(normalizeShellValue(value))
}

function supportsRuntimeProvider(value: unknown): boolean {
  const normalized = normalizeShellValue(value)
  return Boolean(normalized) && (supportsCliProvider(normalized) || normalized.startsWith('custom:'))
}

async function loadLaunchConfig(agentId: string): Promise<Record<string, any>> {
  if (agentId === HERMES_MAIN_AGENT_ID) {
    if (!existsSync(hermesConfigPath)) return {}
    const raw = await readFile(hermesConfigPath, 'utf-8')
    const parsed = (YAML.load(raw) as Record<string, any>) || {}
    return {
      name: 'Hermes Main',
      workspace: parsed?.terminal?.cwd || homedir(),
      model: parsed?.model?.default || '',
      provider: parsed?.model?.provider || '',
    }
  }

  const agentPath = resolve(hermesAgentsDir, `${agentId}.yaml`)
  if (!existsSync(agentPath)) return {}
  const raw = await readFile(agentPath, 'utf-8')
  return (YAML.load(raw) as Record<string, any>) || {}
}

async function resolveTaskRunnerAgent(task: Task, member?: TeamMember): Promise<{
  agentId: string
  runnerName: string
  launchConfig: Record<string, any>
}> {
  if (member) {
    return {
      agentId: member.agentId,
      runnerName: member.name,
      launchConfig: await loadLaunchConfig(member.agentId),
    }
  }

  const candidateTexts = [
    normalizeShellValue(task.owner),
    normalizeShellValue(task.title),
    normalizeShellValue(task.description),
    normalizeShellValue(`${task.title} ${task.description}`),
  ].filter(Boolean)

  for (const candidateText of candidateTexts) {
    const guessedAgentId = guessAgentForRole(candidateText)
    if (!guessedAgentId) continue
    const guessedConfig = await loadLaunchConfig(guessedAgentId)
    if (Object.keys(guessedConfig).length > 0) {
      return {
        agentId: guessedAgentId,
        runnerName: normalizeShellValue(task.owner) || AUTO_TASK_OWNER,
        launchConfig: guessedConfig,
      }
    }
  }

  return {
    agentId: HERMES_MAIN_AGENT_ID,
    runnerName: normalizeShellValue(task.owner) || AUTO_TASK_OWNER,
    launchConfig: await loadLaunchConfig(HERMES_MAIN_AGENT_ID),
  }
}

function getTaskWindowName(task: Task): string {
  return sanitizeTmuxName(`task_${task.id.slice(-8)}`)
}

function resolveBlockedTaskTitles(task: Task, team: Team): string[] {
  return task.blockedBy
    .map(blockedTaskId => team.tasks.find(item => item.id === blockedTaskId))
    .filter((blockedTask): blockedTask is Task => Boolean(blockedTask))
    .map(blockedTask => `${blockedTask.title} [${blockedTask.status}]`)
}

function buildTaskRunnerPrompt(team: Team, task: Task): string {
  const blockedTitles = resolveBlockedTaskTitles(task, team)
  return [
    `你正在处理团队「${team.name}」中的任务。`,
    task.owner ? `负责人：${task.owner}` : '',
    `任务标题：${task.title}`,
    task.description ? `任务说明：${task.description}` : '',
    blockedTitles.length ? `相关依赖：${blockedTitles.join('；')}` : '',
    '请直接开始执行，但把工作拆成短步骤，不要只停留在计划阶段。',
    '除非任务本身确实需要联网搜索、打开网页或验证页面，否则优先使用 CLI、文件系统和当前 workspace，不要默认使用 browser。',
    '如果需要修改当前 workspace 的文件，请直接修改并自行检查。',
    `如果产出是文字、图片、视频或文档，请尽量保存到当前 workspace 下的 team_outputs/${task.id}/ 目录，并在回复里给出绝对路径。`,
    '每完成一个步骤，请输出一个【检查点】，说明已完成内容、待确认项、以及下一步；然后暂停，等待用户回复“继续”或新的修改意见。',
    '如果过程中遇到缺失信息、需要凭证、或者需要用户做选择，请直接提出一个简短明确的问题并等待回复，不要自行硬猜。',
    '最后请用简短中文总结：已完成内容、当前阻塞、下一步。',
  ].filter(Boolean).join('\n')
}

function buildHermesChatCommand(
  agentConfig: Record<string, any>,
  options: {
    query?: string
    worktree?: boolean
    quiet?: boolean
    source?: string
  } = {},
): string {
  const workspace = resolveWorkspacePath(agentConfig.workspace || process.env.HOME || homedir())
  const parts = ['hermes', 'chat']
  const model = normalizeShellValue(agentConfig.model)
  const provider = normalizeShellValue(agentConfig.provider)
  const skills = Array.isArray(agentConfig.skills)
    ? agentConfig.skills.map((item: unknown) => normalizeShellValue(item)).filter(Boolean)
    : []
  const envParts: string[] = []

  if (model) {
    parts.push('-m', model)
  }
  if (skills.length) {
    parts.push('-s', skills.join(','))
  }
  if (supportsRuntimeProvider(provider)) {
    envParts.push(shellEnvAssign('HERMES_INFERENCE_PROVIDER', provider))
  }
  if (options.query) {
    parts.push('-q', options.query)
  }
  if (options.worktree) {
    parts.push('--worktree')
  }
  if (options.quiet) {
    parts.push('--quiet')
  }
  if (options.source) {
    parts.push('--source', options.source)
  }

  const command = `${envParts.join(' ')} ${parts.map(shellQuote).join(' ')}`.trim()
  return `cd -- ${shellQuote(workspace)} && ${command}`
}

async function tmuxCreateSession(sessionName: string): Promise<void> {
  const safeSession = sanitizeTmuxName(sessionName)
  if (await tmuxSessionExists(safeSession)) return
  await runTmux(['new-session', '-d', '-s', safeSession, '-n', 'main'])
}

async function tmuxSpawnAgent(sessionName: string, agentName: string, agentConfig: Record<string, any>): Promise<void> {
  const safeSession = sanitizeTmuxName(sessionName)
  const safeAgent = sanitizeTmuxName(agentName)

  // Create window for the agent
  try {
    await runTmux(['new-window', '-t', safeSession, '-n', safeAgent])
  } catch {}

  // Small delay to ensure window is created
  await new Promise(r => setTimeout(r, 200))

  const cmd = buildHermesChatCommand(agentConfig)
  await runTmux(['send-keys', '-t', `${safeSession}:${safeAgent}`, '-l', cmd])
  await runTmux(['send-keys', '-t', `${safeSession}:${safeAgent}`, 'Enter'])
}

async function tmuxSpawnTaskRunner(sessionName: string, task: Task, team: Team, agentConfig: Record<string, any>): Promise<{ windowName: string; worktreeEnabled: boolean }> {
  const safeSession = sanitizeTmuxName(sessionName)
  const windowName = getTaskWindowName(task)
  const workspace = resolveWorkspacePath(agentConfig.workspace || process.env.HOME || homedir())
  const worktreeEnabled = await workspaceSupportsWorktree(workspace)
  const prompt = buildTaskRunnerPrompt(team, task)
  const command = buildHermesChatCommand(agentConfig, {
    query: prompt,
    worktree: worktreeEnabled,
    quiet: false,
    source: 'tool',
  })

  await tmuxKillWindow(safeSession, windowName)

  try {
    await runTmux(['new-window', '-t', safeSession, '-n', windowName])
  } catch {}

  await new Promise(resolve => setTimeout(resolve, 200))
  await runTmux(['send-keys', '-t', `${safeSession}:${windowName}`, '-l', command])
  await runTmux(['send-keys', '-t', `${safeSession}:${windowName}`, 'Enter'])

  return { windowName, worktreeEnabled }
}

async function tmuxKillWindow(sessionName: string, windowName: string): Promise<void> {
  const safeSession = sanitizeTmuxName(sessionName)
  const safeWindow = sanitizeTmuxName(windowName)
  try {
    await runTmux(['kill-window', '-t', `${safeSession}:${safeWindow}`])
  } catch {}
}

async function tmuxCapturePane(sessionName: string, windowName: string, lines: number = 100): Promise<string> {
  const safeSession = sanitizeTmuxName(sessionName)
  const safeWindow = sanitizeTmuxName(windowName)
  try {
    const { stdout } = await runTmux(['capture-pane', '-t', `${safeSession}:${safeWindow}`, '-p', '-S', `-${lines}`])
    return stdout || ''
  } catch {
    return ''
  }
}

async function tmuxListWindows(sessionName: string): Promise<string[]> {
  const safeSession = sanitizeTmuxName(sessionName)
  try {
    const { stdout } = await runTmux(['list-windows', '-t', safeSession, '-F', '#{window_name}'])
    return stdout.trim().split('\n').filter(Boolean)
  } catch {
    return []
  }
}

async function tmuxSendMessage(sessionName: string, windowName: string, message: string): Promise<void> {
  const safeSession = sanitizeTmuxName(sessionName)
  const safeWindow = sanitizeTmuxName(windowName)
  await runTmux(['send-keys', '-t', `${safeSession}:${safeWindow}`, '-l', normalizeShellValue(message)])
  await runTmux(['send-keys', '-t', `${safeSession}:${safeWindow}`, 'Enter'])
}

async function tmuxSelectLayout(sessionName: string, layout: string = 'tiled'): Promise<void> {
  const safeSession = sanitizeTmuxName(sessionName)
  const safeLayout = String(layout || 'tiled').replace(/[^a-z-]/gi, '') || 'tiled'
  try {
    await runTmux(['select-layout', '-t', safeSession, safeLayout])
  } catch {}
}

async function tmuxKillSession(sessionName: string): Promise<void> {
  const safeSession = sanitizeTmuxName(sessionName)
  try {
    await runTmux(['kill-session', '-t', safeSession])
  } catch {}
}

async function tmuxWindowStatus(sessionName: string, windowName: string): Promise<string> {
  const safeSession = sanitizeTmuxName(sessionName)
  const safeWindow = sanitizeTmuxName(windowName)
  try {
    const { stdout } = await runTmux(['list-windows', '-t', safeSession, '-F', '#{window_name}|#{window_active}'])
    const lines = stdout.trim().split('\n')
    for (const line of lines) {
      const [name, active] = line.split('|')
      if (name === safeWindow) {
        return active === '1' ? 'active' : 'attached'
      }
    }
    return 'detached'
  } catch {
    return 'detached'
  }
}

async function stopTaskRunner(sessionName: string, team: Team, task: Task, nextStatus: Task['status']): Promise<void> {
  if (!task.runtime?.windowName) return

  const output = await tmuxCapturePane(sessionName, task.runtime.windowName, 300)
  const runtimeStatus = await tmuxWindowStatus(sessionName, task.runtime.windowName)
  task.result = await buildTaskResult(task, team, output, nextStatus === 'done' ? 'done' : runtimeStatus)

  await tmuxKillWindow(sessionName, task.runtime.windowName)
  delete task.runtime
}

async function startTaskRunner(team: Team, task: Task): Promise<{
  success: boolean
  memberName: string
  dispatched: boolean
  mode: 'task-runner'
  windowName: string
  sessionCreated: boolean
  worktreeEnabled: boolean
  agentId: string
}> {
  const member = task.owner ? team.members.find(item => item.name === task.owner) : undefined

  await ensureTmuxAvailable()

  let sessionCreated = false
  if (!(await tmuxSessionExists(team.id))) {
    await tmuxCreateSession(team.id)
    sessionCreated = true
  }

  const runner = await resolveTaskRunnerAgent(task, member)
  if (!task.owner) {
    task.owner = runner.runnerName
  }

  const { windowName, worktreeEnabled } = await tmuxSpawnTaskRunner(team.id, task, team, runner.launchConfig)
  task.status = 'in-progress'
  delete task.result
  task.runtime = {
    mode: 'task-runner',
    windowName,
    launchedAt: Date.now(),
    worktree: worktreeEnabled,
  }
  task.updatedAt = Date.now()
  team.updatedAt = task.updatedAt
  await saveTeam(team)
  await tmuxSelectLayout(team.id, 'tiled')

  return {
    success: true,
    memberName: runner.runnerName,
    dispatched: true,
    mode: 'task-runner',
    windowName,
    sessionCreated,
    worktreeEnabled,
    agentId: runner.agentId,
  }
}

// ─── Routes ───────────────────────────────────────────────────────────

export const teamsRoutes = new Router()

// GET /api/teams — list all teams
teamsRoutes.get('/api/teams', async (ctx) => {
  try {
    const teams = await loadAllTeams()
    ctx.body = { teams }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

teamsRoutes.get('/api/teams/clawteam/templates', async (ctx) => {
  try {
    const agentNames = await loadAgentNameMap()
    const templates = await discoverClawTeamTemplates()
    ctx.body = {
      templates: templates.map(template => ({
        ...template,
        members: template.members.map(member => ({
          ...member,
          suggestedAgentName: member.suggestedAgentId ? agentNames[member.suggestedAgentId] || member.suggestedAgentId : '',
        })),
      })),
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

// GET /api/teams/:id — get team details
teamsRoutes.get('/api/teams/:id', async (ctx) => {
  const { id } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }
  ctx.body = team
})

// POST /api/teams — create team
teamsRoutes.post('/api/teams', async (ctx) => {
  const body = ctx.request.body as Record<string, any>
  const { name, description } = body

  if (!name) {
    ctx.status = 400
    ctx.body = { error: 'Name is required' }
    return
  }

  const now = Date.now()
  const team: Team = {
    id: generateId(),
    name,
    description: description || '',
    source: 'manual',
    members: [],
    tasks: [],
    createdAt: now,
    updatedAt: now,
  }

  await saveTeam(team)
  ctx.body = team
})

teamsRoutes.post('/api/teams/import-clawteam', async (ctx) => {
  const body = ctx.request.body as Record<string, any>
  const templateId = String(body.templateId || '').trim()
  const teamName = String(body.teamName || '').trim()
  const mappings = (body.mappings || {}) as Record<string, string>

  if (!templateId || !teamName) {
    ctx.status = 400
    ctx.body = { error: 'templateId and teamName are required' }
    return
  }

  const templates = await discoverClawTeamTemplates()
  const template = templates.find(item => item.id === templateId)
  if (!template) {
    ctx.status = 404
    ctx.body = { error: 'ClawTeam template not found' }
    return
  }

  const now = Date.now()
  const memberRoleToId = new Map<string, string>()
  const members: TeamMember[] = []

  for (const member of template.members) {
    const agentId = String(mappings[member.role] || member.suggestedAgentId || '').trim()
    if (!agentId) continue
    const displayName = humanizeRole(member.role)
    const memberId = `member_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    members.push({
      id: memberId,
      name: displayName,
      agentId,
      status: 'stopped',
    })
    memberRoleToId.set(member.role, memberId)
  }

  const tasks: Task[] = template.tasks.map(task => ({
    id: generateTaskId(),
    title: task.title,
    description: task.description || '',
    owner: task.owner ? humanizeRole(task.owner) : undefined,
    status: 'todo',
    blockedBy: [],
    createdAt: now,
    updatedAt: now,
  }))

  tasks.forEach((task, index) => {
    const sourceTask = template.tasks[index]
    task.blockedBy = resolveBlockedByTaskIds(sourceTask.blockedBy, template.tasks, tasks)
  })

  const team: Team = {
    id: generateId(),
    name: teamName,
    description: template.description,
    source: 'clawteam',
    sourcePath: template.sourcePath,
    members,
    tasks,
    createdAt: now,
    updatedAt: now,
  }

  await saveTeam(team)
  ctx.body = team
})

// PUT /api/teams/:id — update team
teamsRoutes.put('/api/teams/:id', async (ctx) => {
  const { id } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  const body = ctx.request.body as Record<string, any>
  const { name, description } = body

  team.name = name !== undefined ? name : team.name
  team.description = description !== undefined ? description : team.description
  team.updatedAt = Date.now()

  await saveTeam(team)
  ctx.body = team
})

// DELETE /api/teams/:id — delete team
teamsRoutes.delete('/api/teams/:id', async (ctx) => {
  const { id } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  // Kill tmux session if exists
  await tmuxKillSession(id)

  await unlink(getTeamPath(id))
  ctx.body = { success: true }
})

// POST /api/teams/:id/members — add member
teamsRoutes.post('/api/teams/:id/members', async (ctx) => {
  const { id } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  const body = ctx.request.body as Record<string, any>
  const { agentId, name } = body

  if (!agentId || !name) {
    ctx.status = 400
    ctx.body = { error: 'agentId and name are required' }
    return
  }

  // Check if member already exists
  if (team.members.some(m => m.name === name)) {
    ctx.status = 400
    ctx.body = { error: 'Member with this name already exists' }
    return
  }

  const member: TeamMember = {
    id: `member_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    agentId,
    status: 'stopped',
  }

  team.members.push(member)
  team.updatedAt = Date.now()

  await saveTeam(team)
  ctx.body = team
})

// DELETE /api/teams/:id/members/:name — remove member
teamsRoutes.delete('/api/teams/:id/members/:name', async (ctx) => {
  const { id, name } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  const memberIndex = team.members.findIndex(m => m.name === name)
  if (memberIndex === -1) {
    ctx.status = 404
    ctx.body = { error: 'Member not found' }
    return
  }

  // Kill tmux window if running
  await tmuxKillWindow(id, name)

  team.members.splice(memberIndex, 1)
  team.updatedAt = Date.now()

  await saveTeam(team)
  ctx.body = team
})

// POST /api/teams/:id/spawn — spawn all team agents
teamsRoutes.post('/api/teams/:id/spawn', async (ctx) => {
  const { id } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  await ensureTmuxAvailable()

  // Create tmux session for the team
  await tmuxCreateSession(id)

  // Spawn each agent in a tmux window
  for (const member of team.members) {
    try {
      const agentConfig = await loadLaunchConfig(member.agentId)
      await tmuxSpawnAgent(id, member.name, agentConfig)
      member.status = 'running'
    } catch (err: any) {
      console.error(`Failed to spawn agent ${member.name}:`, err.message)
      member.status = 'stopped'
    }
  }

  // Apply tiled layout
  await tmuxSelectLayout(id, 'tiled')

  team.updatedAt = Date.now()
  await saveTeam(team)
  ctx.body = team
})

// POST /api/teams/:id/kill — kill all team agents (stop tmux session)
teamsRoutes.post('/api/teams/:id/kill', async (ctx) => {
  const { id } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  await ensureTmuxAvailable()

  // Kill tmux session
  await tmuxKillSession(id)

  // Update member statuses
  for (const member of team.members) {
    member.status = 'stopped'
  }

  team.updatedAt = Date.now()
  await saveTeam(team)
  ctx.body = team
})

// POST /api/teams/:id/tasks — create task
teamsRoutes.post('/api/teams/:id/tasks', async (ctx) => {
  const { id } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  const body = ctx.request.body as Record<string, any>
  const { title, description, blockedBy } = body

  if (!title) {
    ctx.status = 400
    ctx.body = { error: 'Title is required' }
    return
  }

  const now = Date.now()
  const task: Task = {
    id: generateTaskId(),
    title,
    description: description || '',
    owner: body.owner || undefined,
    status: 'todo',
    blockedBy: blockedBy || [],
    createdAt: now,
    updatedAt: now,
  }

  team.tasks.push(task)
  team.updatedAt = now

  await saveTeam(team)
  ctx.body = task
})

// PUT /api/teams/:id/tasks/:taskId — update task
teamsRoutes.put('/api/teams/:id/tasks/:taskId', async (ctx) => {
  const { id, taskId } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  const task = team.tasks.find(t => t.id === taskId)
  if (!task) {
    ctx.status = 404
    ctx.body = { error: 'Task not found' }
    return
  }

  const body = ctx.request.body as Record<string, any>
  const { title, description, status, blockedBy } = body
  const nextStatus = status !== undefined ? status : task.status
  const shouldStartRunner = nextStatus === 'in-progress' && (task.status !== 'in-progress' || !task.runtime?.windowName)
  const shouldStopRunner = nextStatus !== 'in-progress' && Boolean(task.runtime?.windowName)

  if (title !== undefined) task.title = title
  if (description !== undefined) task.description = description
  if (body.owner !== undefined) task.owner = body.owner
  if (blockedBy !== undefined) task.blockedBy = blockedBy

  if (shouldStartRunner) {
    await startTaskRunner(team, task)
    ctx.body = task
    return
  }

  if (shouldStopRunner) {
    await stopTaskRunner(id, team, task, nextStatus)
  }

  if (status !== undefined) task.status = nextStatus
  task.updatedAt = Date.now()

  team.updatedAt = task.updatedAt
  await saveTeam(team)
  ctx.body = task
})

// DELETE /api/teams/:id/tasks/:taskId — delete task
teamsRoutes.delete('/api/teams/:id/tasks/:taskId', async (ctx) => {
  const { id, taskId } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  const taskIndex = team.tasks.findIndex(t => t.id === taskId)
  if (taskIndex === -1) {
    ctx.status = 404
    ctx.body = { error: 'Task not found' }
    return
  }

  const task = team.tasks[taskIndex]
  if (task?.runtime?.windowName) {
    await tmuxKillWindow(id, task.runtime.windowName)
  }

  team.tasks.splice(taskIndex, 1)
  team.updatedAt = Date.now()

  await saveTeam(team)
  ctx.body = { success: true }
})

teamsRoutes.post('/api/teams/:id/tasks/:taskId/dispatch', async (ctx) => {
  const { id, taskId } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  const task = team.tasks.find(item => item.id === taskId)
  if (!task) {
    ctx.status = 404
    ctx.body = { error: 'Task not found' }
    return
  }

  ctx.body = await startTaskRunner(team, task)
})

teamsRoutes.post('/api/teams/:id/tasks/:taskId/message', async (ctx) => {
  const { id, taskId } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  const task = team.tasks.find(item => item.id === taskId)
  if (!task) {
    ctx.status = 404
    ctx.body = { error: 'Task not found' }
    return
  }

  if (!task.runtime?.windowName) {
    ctx.status = 400
    ctx.body = { error: 'Task runner is not active' }
    return
  }

  const body = (ctx.request.body as Record<string, any>) || {}
  const message = body.message === undefined ? '' : String(body.message)
  await tmuxSendMessage(id, task.runtime.windowName, message)

  ctx.body = { success: true }
})

teamsRoutes.get('/api/teams/artifacts/file', async (ctx) => {
  const rawPath = String(ctx.query.path || '').trim()
  if (!rawPath) {
    ctx.status = 400
    ctx.body = { error: 'Path is required' }
    return
  }

  const fullPath = resolve(rawPath)
  if (!isAllowedArtifactPath(fullPath)) {
    ctx.status = 403
    ctx.body = { error: 'Access denied' }
    return
  }

  try {
    const fileStat = await stat(fullPath)
    if (!fileStat.isFile()) {
      ctx.status = 404
      ctx.body = { error: 'File not found' }
      return
    }
  } catch {
    ctx.status = 404
    ctx.body = { error: 'File not found' }
    return
  }

  ctx.set('Cache-Control', 'no-store')
  if (String(ctx.query.download || '') === '1') {
    ctx.attachment(basename(fullPath))
  } else {
    ctx.set('Content-Disposition', `inline; filename="${basename(fullPath)}"`)
  }

  await send(ctx, basename(fullPath), { root: dirname(fullPath) })
})

// GET /api/teams/:id/board — get board data with agent outputs
teamsRoutes.get('/api/teams/:id/board', async (ctx) => {
  const { id } = ctx.params
  const team = await loadTeam(id)
  if (!team) {
    ctx.status = 404
    ctx.body = { error: 'Team not found' }
    return
  }

  await ensureTmuxAvailable()

  // Get window outputs for each member
  const memberOutputs: Record<string, { output: string; status: string }> = {}
  for (const member of team.members) {
    try {
      const output = await tmuxCapturePane(id, member.name, 200)
      const status = await tmuxWindowStatus(id, member.name)
      memberOutputs[member.name] = { output, status }
    } catch {
      memberOutputs[member.name] = { output: '', status: 'detached' }
    }
  }

  const taskOutputs: Array<{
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
  }> = []
  let teamChanged = false

  for (const task of team.tasks) {
    if (task.runtime?.windowName && task.runtime.mode === 'task-runner') {
      try {
        const output = await tmuxCapturePane(id, task.runtime.windowName, 300)
        const status = await tmuxWindowStatus(id, task.runtime.windowName)
        const nextResult = await buildTaskResult(task, team, output, status)
        if (taskResultSignature(task.result) !== taskResultSignature(nextResult)) {
          task.result = nextResult
          teamChanged = true
        } else if (task.result) {
          nextResult.updatedAt = task.result.updatedAt
        }
        taskOutputs.push({
          taskId: task.id,
          title: task.title,
          owner: task.owner,
          windowName: task.runtime.windowName,
          output,
          status,
          mode: task.runtime.mode,
          worktree: task.runtime.worktree,
          live: true,
          workspacePath: nextResult.workspacePath,
          worktreePath: nextResult.worktreePath,
          awaitingInput: nextResult.awaitingInput,
          checkpointPending: nextResult.checkpointPending,
          artifacts: nextResult.artifacts,
        })
      } catch {
        const result = task.result
        taskOutputs.push({
          taskId: task.id,
          title: task.title,
          owner: task.owner,
          windowName: task.runtime.windowName,
          output: result?.output || '',
          status: 'detached',
          mode: task.runtime.mode,
          worktree: task.runtime.worktree,
          live: false,
          workspacePath: result?.workspacePath,
          worktreePath: result?.worktreePath,
          awaitingInput: result?.awaitingInput,
          checkpointPending: result?.checkpointPending,
          artifacts: result?.artifacts || [],
        })
      }
      continue
    }

    if (task.result) {
      taskOutputs.push({
        taskId: task.id,
        title: task.title,
        owner: task.owner,
        windowName: '',
        output: task.result.output,
        status: task.status,
        mode: 'task-runner',
        worktree: Boolean(task.result.worktreePath),
        live: false,
        workspacePath: task.result.workspacePath,
        worktreePath: task.result.worktreePath,
        awaitingInput: task.result.awaitingInput,
        checkpointPending: task.result.checkpointPending,
        artifacts: task.result.artifacts || [],
      })
    }
  }

  if (teamChanged) {
    team.updatedAt = Date.now()
    await saveTeam(team)
  }

  // Check if tmux session exists
  const sessionExists = await tmuxSessionExists(id)
  const windows = sessionExists ? await tmuxListWindows(id) : []

  ctx.body = {
    team,
    memberOutputs,
    taskOutputs,
    sessionExists,
    windows,
  }
})

// GET /api/team-agents/list — list available agents for adding to team
teamsRoutes.get('/api/team-agents/list', async (ctx) => {
  try {
    const files = existsSync(hermesAgentsDir) ? await readdir(hermesAgentsDir) : []
    const agents: { id: string; name: string; description: string; category?: string; provider?: string; model?: string }[] = []
    
    for (const file of files) {
      if (!file.endsWith('.yaml')) continue
      try {
        const yaml = await import('js-yaml')
        const raw = await readFile(resolve(hermesAgentsDir, file), 'utf-8')
        const agent = yaml.load(raw) as Record<string, any>
        if (agent) {
          agents.push({
            id: file.replace('.yaml', ''),
            name: agent.name || file.replace('.yaml', ''),
            description: agent.description || '',
            category: agent.category || '',
            provider: agent.provider || '',
            model: agent.model || '',
          })
        }
      } catch {}
    }
    agents.push({
      id: 'hermes-main',
      name: 'Hermes Main',
      description: 'Hermes 全局主 Agent',
      category: 'Hermes 原生',
      provider: 'minimax',
      model: 'MiniMax-M2.7',
    })
    ctx.body = { agents }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
})

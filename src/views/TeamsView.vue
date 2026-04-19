<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  NButton,
  NCard,
  NDivider,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NPopconfirm,
  NSelect,
  NSpace,
  NSpin,
  NTag,
  NText,
  useMessage,
} from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  addMember,
  createTask,
  createTeam,
  deleteTask,
  deleteTeam,
  dispatchTask,
  fetchAvailableAgents,
  fetchClawTeamTemplates,
  fetchTeam,
  fetchTeams,
  getBoardData,
  importClawTeamTemplate,
  killTeam,
  removeMember,
  sendTaskMessage,
  spawnTeam,
  updateTask,
  updateTeam,
  type AvailableAgent,
  type BoardData,
  type ClawTeamTemplate,
  type TaskArtifact,
  type Task,
  type Team,
  type TeamMember,
} from '@/api/teams'
import { getApiKey, getBaseUrlValue } from '@/api/client'
import MarkdownRenderer from '@/components/chat/MarkdownRenderer.vue'

const { t } = useI18n()
const message = useMessage()

const loading = ref(false)
const importing = ref(false)
const teams = ref<Team[]>([])
const templates = ref<ClawTeamTemplate[]>([])
const availableAgents = ref<AvailableAgent[]>([])

const showTeamModal = ref(false)
const editingTeam = ref<Team | null>(null)
const teamFormData = ref({ name: '', description: '' })

const showImportModal = ref(false)
const selectedTemplateId = ref('')
const importTeamName = ref('')
const importMappings = ref<Record<string, string>>({})

const showTeamDrawer = ref(false)
const selectedTeam = ref<Team | null>(null)
const boardData = ref<BoardData | null>(null)
const boardPolling = ref<number | null>(null)
const spawningTeam = ref(false)
const killingTeam = ref(false)

const showMemberModal = ref(false)
const memberFormData = ref({ agentId: '', name: '' })

const showTaskModal = ref(false)
const editingTask = ref<Task | null>(null)
const taskFormData = ref<{ title: string; description: string; owner: string; status: 'todo' | 'in-progress' | 'done'; blockedBy: string[] }>({
  title: '',
  description: '',
  owner: '',
  status: 'todo',
  blockedBy: [],
})
const quickAssignInput = ref('')
const taskReplyDrafts = ref<Record<string, string>>({})
const taskReplyLoading = ref<Record<string, boolean>>({})

const selectedTemplate = computed(() => templates.value.find(template => template.id === selectedTemplateId.value) || null)
const selectedTeamRunning = computed(() => Boolean(boardData.value?.sessionExists))
const agentOptions = computed(() => availableAgents.value.map(agent => ({
  label: formatAgentOptionLabel(agent),
  value: agent.id,
})))
const memberNameOptions = computed(() => (selectedTeam.value?.members || []).map(member => ({
  label: displayRoleName(member.name),
  value: member.name,
})))
const taskBlockedByOptions = computed(() => {
  if (!selectedTeam.value) return []
  return selectedTeam.value.tasks
    .filter(task => task.id !== editingTask.value?.id)
    .map(task => ({ label: task.title, value: task.id }))
})

const todoTasks = computed(() => selectedTeam.value?.tasks.filter(task => task.status === 'todo') || [])
const inProgressTasks = computed(() => selectedTeam.value?.tasks.filter(task => task.status === 'in-progress') || [])
const doneTasks = computed(() => selectedTeam.value?.tasks.filter(task => task.status === 'done') || [])

onMounted(() => {
  loadPage()
})

onUnmounted(() => {
  stopBoardPolling()
})

watch(selectedTemplateId, () => {
  const template = selectedTemplate.value
  if (!template) return
  importTeamName.value = template.name
  importMappings.value = Object.fromEntries(
    template.members.map(member => [member.role, member.suggestedAgentId || '']),
  )
})

watch(boardData, async () => {
  if (!boardData.value) return
  await nextTick()
})

async function loadPage() {
  loading.value = true
  try {
    const [teamsResult, templatesResult, agentsResult] = await Promise.all([
      fetchTeams(),
      fetchClawTeamTemplates(),
      fetchAvailableAgents(),
    ])
    teams.value = teamsResult
    templates.value = templatesResult
    availableAgents.value = agentsResult
  } catch (err: any) {
    console.error('Failed to load teams page:', err)
    message.error(err.message || t('teams.loadFailed'))
  } finally {
    loading.value = false
  }
}

function openCreateTeam() {
  editingTeam.value = null
  teamFormData.value = { name: '', description: '' }
  showTeamModal.value = true
}

function openEditTeam(team: Team) {
  editingTeam.value = team
  teamFormData.value = {
    name: team.name,
    description: team.description || '',
  }
  showTeamModal.value = true
}

async function handleSaveTeam() {
  if (!teamFormData.value.name.trim()) {
    message.warning(t('teams.nameRequired'))
    return
  }

  try {
    if (editingTeam.value) {
      await updateTeam(editingTeam.value.id, {
        name: teamFormData.value.name.trim(),
        description: teamFormData.value.description.trim(),
      })
      message.success(t('teams.teamUpdated'))
    } else {
      await createTeam(teamFormData.value.name.trim(), teamFormData.value.description.trim())
      message.success(t('teams.teamCreated'))
    }
    showTeamModal.value = false
    await loadPage()
    if (selectedTeam.value) {
      selectedTeam.value = await fetchTeam(selectedTeam.value.id)
    }
  } catch (err: any) {
    console.error('Failed to save team:', err)
    message.error(err.message || t('teams.saveFailed'))
  }
}

function openImportModal(template?: ClawTeamTemplate) {
  if (template) {
    selectedTemplateId.value = template.id
  } else if (!selectedTemplateId.value && templates.value[0]) {
    selectedTemplateId.value = templates.value[0].id
  }
  if (!selectedTemplate.value && templates.value[0]) {
    selectedTemplateId.value = templates.value[0].id
  }
  showImportModal.value = true
}

async function handleImportTeam() {
  if (!selectedTemplate.value) {
    message.warning(t('teams.selectTemplateRequired'))
    return
  }
  if (!importTeamName.value.trim()) {
    message.warning(t('teams.nameRequired'))
    return
  }

  const hasAtLeastOneMappedMember = selectedTemplate.value.members.some(member => importMappings.value[member.role])
  if (!hasAtLeastOneMappedMember) {
    message.warning(t('teams.mapMemberRequired'))
    return
  }

  importing.value = true
  try {
    const team = await importClawTeamTemplate({
      templateId: selectedTemplate.value.id,
      teamName: importTeamName.value.trim(),
      mappings: importMappings.value,
    })
    message.success(t('teams.importedFromClawteam'))
    showImportModal.value = false
    await loadPage()
    await handleOpenTeam(team)
  } catch (err: any) {
    console.error('Failed to import clawteam template:', err)
    message.error(err.message || t('teams.importFailed'))
  } finally {
    importing.value = false
  }
}

async function handleDeleteTeam(id: string) {
  try {
    await deleteTeam(id)
    if (selectedTeam.value?.id === id) {
      closeTeamDrawer()
    }
    await loadPage()
    message.success(t('teams.teamDeleted'))
  } catch (err: any) {
    console.error('Failed to delete team:', err)
    message.error(err.message || t('teams.deleteFailed'))
  }
}

async function handleOpenTeam(team: Team) {
  try {
    selectedTeam.value = await fetchTeam(team.id)
    showTeamDrawer.value = true
    startBoardPolling(team.id)
  } catch (err: any) {
    console.error('Failed to open team:', err)
    message.error(err.message || t('teams.loadFailed'))
  }
}

function closeTeamDrawer() {
  showTeamDrawer.value = false
  selectedTeam.value = null
  boardData.value = null
  stopBoardPolling()
}

function startBoardPolling(teamId: string) {
  stopBoardPolling()
  loadBoardData(teamId, true)
  boardPolling.value = window.setInterval(() => {
    if (selectedTeam.value) {
      loadBoardData(selectedTeam.value.id, true)
    }
  }, 3000)
}

function stopBoardPolling() {
  if (boardPolling.value) {
    clearInterval(boardPolling.value)
    boardPolling.value = null
  }
}

async function loadBoardData(teamId: string, silent = false) {
  try {
    const nextBoardData = await getBoardData(teamId)
    boardData.value = nextBoardData
    selectedTeam.value = nextBoardData.team
  } catch (err: any) {
    console.error('Failed to load board data:', err)
    if (!silent) {
      message.error(err.message || t('teams.boardLoadFailed'))
    }
  }
}

async function handleSpawnTeam() {
  if (!selectedTeam.value) return
  if (selectedTeam.value.members.length === 0) {
    message.warning(t('teams.addMembersBeforeSpawn'))
    return
  }

  spawningTeam.value = true
  try {
    const updated = await spawnTeam(selectedTeam.value.id)
    selectedTeam.value = updated
    await loadPage()
    await loadBoardData(updated.id)
    message.success(t('teams.teamSpawned'))
  } catch (err: any) {
    console.error('Failed to spawn team:', err)
    message.error(err.message || t('teams.spawnFailed'))
  } finally {
    spawningTeam.value = false
  }
}

async function handleKillTeam() {
  if (!selectedTeam.value) return
  killingTeam.value = true
  try {
    const updated = await killTeam(selectedTeam.value.id)
    selectedTeam.value = updated
    await loadPage()
    await loadBoardData(updated.id)
    message.success(t('teams.teamStopped'))
  } catch (err: any) {
    console.error('Failed to stop team:', err)
    message.error(err.message || t('teams.stopFailed'))
  } finally {
    killingTeam.value = false
  }
}

function openAddMember() {
  memberFormData.value = { agentId: '', name: '' }
  showMemberModal.value = true
}

async function handleSaveMember() {
  if (!selectedTeam.value || !memberFormData.value.agentId || !memberFormData.value.name.trim()) {
    message.warning(t('teams.agentAndMemberRequired'))
    return
  }

  try {
    selectedTeam.value = await addMember(
      selectedTeam.value.id,
      memberFormData.value.agentId,
      memberFormData.value.name.trim(),
    )
    showMemberModal.value = false
    await loadPage()
    message.success(t('teams.memberAdded'))
  } catch (err: any) {
    console.error('Failed to add member:', err)
    message.error(err.message || t('teams.saveFailed'))
  }
}

async function handleRemoveMember(member: TeamMember) {
  if (!selectedTeam.value) return
  try {
    selectedTeam.value = await removeMember(selectedTeam.value.id, member.name)
    await loadPage()
    message.success(t('teams.memberRemoved'))
  } catch (err: any) {
    console.error('Failed to remove member:', err)
    message.error(err.message || t('teams.saveFailed'))
  }
}

function openCreateTask() {
  editingTask.value = null
  taskFormData.value = { title: '', description: '', owner: '', status: 'todo', blockedBy: [] }
  showTaskModal.value = true
}

function openEditTask(task: Task) {
  editingTask.value = task
  taskFormData.value = {
    title: task.title,
    description: task.description || '',
    owner: task.owner || '',
    status: task.status,
    blockedBy: [...task.blockedBy],
  }
  showTaskModal.value = true
}

async function handleSaveTask() {
  if (!selectedTeam.value || !taskFormData.value.title.trim()) {
    message.warning(t('teams.taskTitleRequired'))
    return
  }

  try {
    if (editingTask.value) {
      await updateTask(selectedTeam.value.id, editingTask.value.id, {
        title: taskFormData.value.title.trim(),
        description: taskFormData.value.description.trim(),
        owner: taskFormData.value.owner || undefined,
        status: taskFormData.value.status,
        blockedBy: taskFormData.value.blockedBy,
      })
      message.success(t('teams.taskUpdated'))
    } else {
      await createTask(selectedTeam.value.id, {
        title: taskFormData.value.title.trim(),
        description: taskFormData.value.description.trim(),
        owner: taskFormData.value.owner || undefined,
        blockedBy: taskFormData.value.blockedBy,
      })
      message.success(t('teams.taskCreated'))
    }
    selectedTeam.value = await fetchTeam(selectedTeam.value.id)
    await loadPage()
    await loadBoardData(selectedTeam.value.id, true)
    showTaskModal.value = false
  } catch (err: any) {
    console.error('Failed to save task:', err)
    message.error(err.message || t('teams.taskSaveFailed'))
  }
}

async function handleDeleteTask(task: Task) {
  if (!selectedTeam.value) return
  try {
    await deleteTask(selectedTeam.value.id, task.id)
    selectedTeam.value = await fetchTeam(selectedTeam.value.id)
    await loadPage()
    await loadBoardData(selectedTeam.value.id, true)
    message.success(t('teams.taskDeleted'))
  } catch (err: any) {
    console.error('Failed to delete task:', err)
    message.error(err.message || t('teams.taskDeleteFailed'))
  }
}

async function handleTaskStatus(task: Task, status: 'todo' | 'in-progress' | 'done') {
  if (!selectedTeam.value) return
  try {
    await updateTask(selectedTeam.value.id, task.id, { status })
    selectedTeam.value = await fetchTeam(selectedTeam.value.id)
    await loadPage()
    await loadBoardData(selectedTeam.value.id, true)
  } catch (err: any) {
    console.error('Failed to update task:', err)
    message.error(err.message || t('teams.taskStatusFailed'))
  }
}

async function handleDispatchTask(task: Task) {
  if (!selectedTeam.value) return

  try {
    await dispatchTask(selectedTeam.value.id, task.id)
    await loadPage()
    await loadBoardData(selectedTeam.value.id, true)
    message.success(t('teams.taskDispatched'))
  } catch (err: any) {
    console.error('Failed to dispatch task:', err)
    message.error(err.message || t('teams.taskDispatchFailed'))
  }
}

async function handleSendTaskReply(taskId: string, presetMessage?: string) {
  if (!selectedTeam.value) return

  const rawMessage = presetMessage !== undefined ? presetMessage : (taskReplyDrafts.value[taskId] || '')
  if (!rawMessage.trim() && presetMessage === undefined) {
    message.warning(t('teams.taskReplyRequired'))
    return
  }

  taskReplyLoading.value = {
    ...taskReplyLoading.value,
    [taskId]: true,
  }

  try {
    await sendTaskMessage(selectedTeam.value.id, taskId, rawMessage)
    taskReplyDrafts.value = {
      ...taskReplyDrafts.value,
      [taskId]: '',
    }
    message.success(t('teams.taskReplySent'))
    await loadBoardData(selectedTeam.value.id, true)
  } catch (err: any) {
    console.error('Failed to send task reply:', err)
    message.error(err.message || t('teams.taskReplyFailed'))
  } finally {
    taskReplyLoading.value = {
      ...taskReplyLoading.value,
      [taskId]: false,
    }
  }
}

function normalizeQuickMatch(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
}

function resolveQuickAssignOwner(rawOwner: string): TeamMember | null {
  if (!selectedTeam.value) return null

  const normalized = normalizeQuickMatch(rawOwner)
  if (!normalized) return null

  const exactMatch = selectedTeam.value.members.find(member => {
    const aliases = [
      member.name,
      displayRoleName(member.name),
      member.agentId,
      getAgentName(member.agentId),
    ]
    return aliases.some(alias => normalizeQuickMatch(alias) === normalized)
  })
  if (exactMatch) return exactMatch

  const fuzzyMatches = selectedTeam.value.members.filter(member => {
    const aliases = [
      member.name,
      displayRoleName(member.name),
      member.agentId,
      getAgentName(member.agentId),
    ]
    return aliases.some(alias => {
      const next = normalizeQuickMatch(alias)
      return next.includes(normalized) || normalized.includes(next)
    })
  })

  return fuzzyMatches.length === 1 ? fuzzyMatches[0] : null
}

function parseQuickAssignSentence(input: string): { title: string; owner?: string; ownerMatched: boolean } {
  const raw = String(input || '').trim()
  const patterns: Array<{ regex: RegExp; owner: 'first' | 'second'; title: 'first' | 'second' }> = [
    { regex: /^(.+?)\s*[:：]\s*(.+)$/u, owner: 'first', title: 'second' },
    { regex: /^(?:让|请)?\s*(.+?)\s*(?:负责|处理|跟进|完成)\s+(.+)$/u, owner: 'first', title: 'second' },
    { regex: /^(?:把)?\s*(.+?)\s*(?:分给|交给|指派给)\s+(.+)$/u, owner: 'second', title: 'first' },
  ]

  for (const pattern of patterns) {
    const match = raw.match(pattern.regex)
    if (!match) continue

    const ownerRaw = (pattern.owner === 'first' ? match[1] : match[2])?.trim() || ''
    const title = (pattern.title === 'first' ? match[1] : match[2])?.trim() || ''
    const member = resolveQuickAssignOwner(ownerRaw)
    return {
      title: title || raw,
      owner: member?.name || ownerRaw || undefined,
      ownerMatched: Boolean(member),
    }
  }

  return {
    title: raw,
    ownerMatched: true,
  }
}

async function handleQuickAssign() {
  if (!selectedTeam.value) return
  if (!quickAssignInput.value.trim()) {
    message.warning(t('teams.quickAssignRequired'))
    return
  }

  const parsed = parseQuickAssignSentence(quickAssignInput.value)
  if (!parsed.title.trim()) {
    message.warning(t('teams.quickAssignRequired'))
    return
  }

  try {
    const createdTask = await createTask(selectedTeam.value.id, {
      title: parsed.title.trim(),
      owner: parsed.owner,
    })

    let dispatched = false
    try {
      await dispatchTask(selectedTeam.value.id, createdTask.id)
      dispatched = true
    } catch (dispatchErr) {
      console.error('Failed to dispatch quick task:', dispatchErr)
    }

    await loadPage()
    await loadBoardData(selectedTeam.value.id, true)
    quickAssignInput.value = ''
    if (dispatched) {
      message.success(t('teams.quickAssignCreatedAndDispatched'))
    } else if (!parsed.ownerMatched && parsed.owner) {
      message.warning(t('teams.quickAssignOwnerNotFound'))
    } else {
      message.success(t('teams.quickAssignCreated'))
    }
  } catch (err: any) {
    console.error('Failed to quick assign task:', err)
    message.error(err.message || t('teams.taskSaveFailed'))
  }
}

function getAgentName(agentId: string): string {
  return availableAgents.value.find(agent => agent.id === agentId)?.name || agentId
}

function formatAgentOptionLabel(agent: AvailableAgent): string {
  const details = [agent.category, agent.provider && agent.model ? `${agent.provider} / ${agent.model}` : '']
    .filter(Boolean)
    .join(' · ')
  return details ? `${agent.name} · ${details}` : agent.name
}

function displayRoleName(value: string): string {
  const normalized = value.trim().toLowerCase()
  const map: Record<string, string> = {
    architect: '架构师',
    backend: '后端开发',
    frontend: '前端开发',
    tester: '测试',
    leader: '负责人',
    research: '研究员',
    analyst: '分析师',
    developer: '开发',
  }
  return map[normalized] || value
}

function formatTime(ts: number) {
  return new Date(ts).toLocaleString()
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`
}

function buildArtifactUrl(path: string, download = false): string {
  const base = getBaseUrlValue()
  const params = new URLSearchParams({ path })
  const token = getApiKey()
  if (token) {
    params.set('token', token)
  }
  if (download) {
    params.set('download', '1')
  }
  return `${base}/api/teams/artifacts/file?${params.toString()}`
}

function isMarkdownArtifact(artifact: TaskArtifact): boolean {
  return artifact.kind === 'text' && /\.md$/i.test(artifact.name)
}

function artifactKindLabel(artifact: TaskArtifact): string {
  const map: Record<TaskArtifact['kind'], string> = {
    image: t('teams.artifactImage'),
    video: t('teams.artifactVideo'),
    audio: t('teams.artifactAudio'),
    document: t('teams.artifactDocument'),
    text: t('teams.artifactText'),
    other: t('teams.artifactFile'),
  }
  return map[artifact.kind]
}

function sourceLabel(team: Team) {
  return team.source === 'clawteam' ? t('teams.sourceClawteam') : t('teams.sourceManual')
}

function renderTaskSectionTitle(key: 'todo' | 'in-progress' | 'done') {
  if (key === 'todo') return t('teams.todo')
  if (key === 'in-progress') return t('teams.inProgress')
  return t('teams.done')
}
</script>

<template>
  <div class="teams-view">
    <header class="page-header">
      <div>
        <h2 class="header-title">{{ t('teams.title') }}</h2>
        <p class="header-subtitle">{{ t('teams.simpleSubtitle') }}</p>
      </div>
      <NSpace>
        <NButton size="small" @click="loadPage">{{ t('common.refresh') }}</NButton>
        <NButton v-if="templates.length > 0" size="small" type="primary" @click="openImportModal()">
          {{ t('teams.importClawteam') }}
        </NButton>
        <NButton size="small" @click="openCreateTeam">
          {{ t('teams.createTeam') }}
        </NButton>
      </NSpace>
    </header>

    <div class="teams-content">
      <NSpin :show="loading">
        <div class="quick-start">
          <NCard class="quick-card quick-card-primary">
            <div class="quick-card-body">
              <div>
                <div class="quick-card-title">{{ t('teams.beginnerStart') }}</div>
                <div class="quick-card-text">{{ t('teams.beginnerStartDesc') }}</div>
              </div>
              <NSpace>
                <NButton v-if="templates.length > 0" type="primary" @click="openImportModal()">
                  {{ t('teams.importClawteam') }}
                </NButton>
                <NButton @click="openCreateTeam">
                  {{ t('teams.createEmptyTeam') }}
                </NButton>
              </NSpace>
            </div>
          </NCard>
        </div>

        <section v-if="templates.length > 0" class="section-block">
          <div class="section-head">
            <div>
              <h3 class="section-title">{{ t('teams.clawteamTemplates') }}</h3>
              <p class="section-subtitle">{{ t('teams.clawteamTemplatesDesc') }}</p>
            </div>
          </div>
          <div class="template-grid">
            <NCard v-for="template in templates" :key="template.id" hoverable class="template-card">
              <template #header>
                <div class="template-header">
                  <span class="template-name">{{ template.name }}</span>
                  <NTag size="small" type="info">{{ t('teams.templateLabel') }}</NTag>
                </div>
              </template>
              <p class="template-description">{{ template.description }}</p>
              <div class="template-meta">
                <span>{{ t('teams.memberCount', { count: template.members.length }) }}</span>
                <span>{{ t('teams.taskCount', { count: template.tasks.length }) }}</span>
              </div>
              <div class="template-roles">
                <NTag v-for="member in template.members" :key="member.role" size="small">
                  {{ displayRoleName(member.role) }}
                </NTag>
              </div>
              <template #footer>
                <NButton type="primary" block @click="openImportModal(template)">
                  {{ t('teams.useTemplate') }}
                </NButton>
              </template>
            </NCard>
          </div>
        </section>

        <section class="section-block">
          <div class="section-head">
            <div>
              <h3 class="section-title">{{ t('teams.yourTeams') }}</h3>
              <p class="section-subtitle">{{ t('teams.yourTeamsDesc') }}</p>
            </div>
          </div>

          <div v-if="teams.length === 0" class="empty-wrap">
            <NEmpty :description="t('teams.noTeams')">
              <template #extra>
                <NSpace>
                  <NButton v-if="templates.length > 0" type="primary" @click="openImportModal()">
                    {{ t('teams.importClawteam') }}
                  </NButton>
                  <NButton @click="openCreateTeam">
                    {{ t('teams.createFirst') }}
                  </NButton>
                </NSpace>
              </template>
            </NEmpty>
          </div>

          <div v-else class="teams-grid">
            <NCard
              v-for="team in teams"
              :key="team.id"
              hoverable
              class="team-card"
              @click="handleOpenTeam(team)"
            >
              <template #header>
                <div class="team-card-header">
                  <div>
                    <div class="team-name">{{ team.name }}</div>
                    <div class="team-origin">{{ sourceLabel(team) }}</div>
                  </div>
                  <NTag size="small">{{ t('teams.memberCount', { count: team.members.length }) }}</NTag>
                </div>
              </template>
              <p class="team-description">{{ team.description || t('teams.noDescription') }}</p>
              <div class="team-stats">
                <span>{{ t('teams.taskCount', { count: team.tasks.length }) }}</span>
                <span>{{ t('teams.updatedAt') }}: {{ formatTime(team.updatedAt) }}</span>
              </div>
              <template #footer>
                <NSpace>
                  <NButton size="small" @click.stop="handleOpenTeam(team)">{{ t('teams.openTeam') }}</NButton>
                  <NButton size="small" @click.stop="openEditTeam(team)">{{ t('common.edit') }}</NButton>
                  <NPopconfirm @positive-click="handleDeleteTeam(team.id)">
                    <template #trigger>
                      <NButton size="small" type="error" @click.stop>{{ t('common.delete') }}</NButton>
                    </template>
                    {{ t('teams.confirmDelete') }}
                  </NPopconfirm>
                </NSpace>
              </template>
            </NCard>
          </div>
        </section>
      </NSpin>
    </div>

    <NModal v-model:show="showTeamModal" preset="card" :title="editingTeam ? t('teams.editTeam') : t('teams.createTeam')" style="width: 460px; max-width: 92vw;">
      <NForm :model="teamFormData" label-placement="top">
        <NFormItem :label="t('teams.name')" required>
          <NInput v-model:value="teamFormData.name" :placeholder="t('teams.namePlaceholder')" />
        </NFormItem>
        <NFormItem :label="t('teams.description')">
          <NInput v-model:value="teamFormData.description" :placeholder="t('teams.descriptionPlaceholder')" type="textarea" :rows="3" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="showTeamModal = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" @click="handleSaveTeam">{{ editingTeam ? t('common.save') : t('common.create') }}</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="showImportModal" preset="card" :title="t('teams.importClawteam')" style="width: 720px; max-width: 94vw;">
      <div class="import-layout">
        <div class="import-section">
          <div class="import-title">{{ t('teams.chooseTemplate') }}</div>
          <NSelect
            v-model:value="selectedTemplateId"
            :options="templates.map(template => ({ label: template.name, value: template.id }))"
            :placeholder="t('teams.chooseTemplate')"
          />
        </div>

        <div v-if="selectedTemplate" class="import-section">
          <div class="import-title">{{ t('teams.importTeamName') }}</div>
          <NInput v-model:value="importTeamName" :placeholder="t('teams.namePlaceholder')" />
        </div>

        <div v-if="selectedTemplate" class="import-section">
          <div class="import-title">{{ t('teams.mapMembers') }}</div>
          <p class="import-help">{{ t('teams.mapMembersDesc') }}</p>
          <div class="mapping-list">
            <div v-for="member in selectedTemplate.members" :key="member.role" class="mapping-item">
              <div class="mapping-role">
                <div class="mapping-role-name">{{ displayRoleName(member.role) }}</div>
                <div class="mapping-role-hint" v-if="member.suggestedAgentName">
                  {{ t('teams.recommendedAgent') }}: {{ member.suggestedAgentName }}
                </div>
              </div>
              <NSelect
                v-model:value="importMappings[member.role]"
                :options="agentOptions"
                clearable
                filterable
                :placeholder="t('teams.selectAgent')"
              />
            </div>
          </div>
        </div>

        <div v-if="selectedTemplate" class="import-preview">
          <div class="import-title">{{ t('teams.importPreview') }}</div>
          <div class="preview-grid">
            <div class="preview-box">
              <div class="preview-label">{{ t('teams.members') }}</div>
              <NTag v-for="member in selectedTemplate.members" :key="member.role" size="small">{{ member.role }}</NTag>
            </div>
            <div class="preview-box">
              <div class="preview-label">{{ t('teams.tasks') }}</div>
              <NTag v-for="task in selectedTemplate.tasks.slice(0, 6)" :key="task.title" size="small">{{ task.title }}</NTag>
            </div>
          </div>
        </div>
      </div>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="showImportModal = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" :loading="importing" @click="handleImportTeam">{{ t('teams.importNow') }}</NButton>
        </NSpace>
      </template>
    </NModal>

    <NDrawer v-model:show="showTeamDrawer" :width="960" placement="right" @after-leave="closeTeamDrawer">
      <NDrawerContent :title="selectedTeam?.name || t('teams.details')" closable>
        <template #header>
          <div class="drawer-header">
            <div>
              <div class="drawer-title">{{ selectedTeam?.name }}</div>
              <div class="drawer-subtitle">{{ selectedTeam ? sourceLabel(selectedTeam) : '' }}</div>
            </div>
            <NSpace>
              <NButton size="small" @click="selectedTeam && openEditTeam(selectedTeam)">{{ t('common.edit') }}</NButton>
              <NButton size="small" :loading="spawningTeam" :disabled="killingTeam" @click="handleSpawnTeam">{{ t('teams.spawnTeam') }}</NButton>
              <NButton size="small" :loading="killingTeam" :disabled="spawningTeam" @click="handleKillTeam">{{ t('teams.stopTeam') }}</NButton>
            </NSpace>
          </div>
        </template>

        <div v-if="selectedTeam" class="drawer-body">
          <div class="overview-grid">
            <NCard size="small">
              <div class="overview-label">{{ t('teams.runningStatus') }}</div>
              <div class="overview-value">
                <NTag :type="selectedTeamRunning ? 'success' : 'default'">
                  {{ selectedTeamRunning ? t('teams.sessionActive') : t('teams.sessionInactive') }}
                </NTag>
              </div>
            </NCard>
            <NCard size="small">
              <div class="overview-label">{{ t('teams.members') }}</div>
              <div class="overview-value">{{ selectedTeam.members.length }}</div>
            </NCard>
            <NCard size="small">
              <div class="overview-label">{{ t('teams.tasks') }}</div>
              <div class="overview-value">{{ selectedTeam.tasks.length }}</div>
            </NCard>
            <NCard size="small">
              <div class="overview-label">{{ t('teams.updatedAt') }}</div>
              <div class="overview-value">{{ formatTime(selectedTeam.updatedAt) }}</div>
            </NCard>
          </div>

          <NDivider />

          <section class="detail-section">
            <div class="section-head">
              <div>
                <h3 class="section-title">{{ t('teams.members') }}</h3>
                <p class="section-subtitle">{{ t('teams.membersHelp') }}</p>
              </div>
              <NButton size="small" @click="openAddMember">{{ t('teams.addMember') }}</NButton>
            </div>
            <div v-if="selectedTeam.members.length === 0" class="empty-inline">
              <NText depth="3">{{ t('teams.noMembers') }}</NText>
            </div>
            <div v-else class="member-list">
              <NCard v-for="member in selectedTeam.members" :key="member.id" size="small">
                <div class="member-row">
                  <div>
                    <div class="member-name">{{ displayRoleName(member.name) }}</div>
                    <div class="member-agent">{{ getAgentName(member.agentId) }}</div>
                  </div>
                  <NSpace align="center">
                    <NTag :type="member.status === 'running' ? 'success' : 'default'" size="small">
                      {{ member.status === 'running' ? t('teams.memberRunning') : t('teams.memberStopped') }}
                    </NTag>
                    <NPopconfirm @positive-click="handleRemoveMember(member)">
                      <template #trigger>
                        <NButton size="small" type="error">{{ t('teams.removeMember') }}</NButton>
                      </template>
                      {{ t('teams.confirmDelete') }}
                    </NPopconfirm>
                  </NSpace>
                </div>
              </NCard>
            </div>
          </section>

          <NDivider />

          <section class="detail-section">
            <div class="section-head">
              <div>
                <h3 class="section-title">{{ t('teams.tasks') }}</h3>
                <p class="section-subtitle">{{ t('teams.tasksHelp') }}</p>
              </div>
              <NButton size="small" type="primary" @click="openCreateTask">{{ t('teams.createTask') }}</NButton>
            </div>

            <NCard size="small" class="quick-assign-card">
              <div class="quick-assign-head">
                <div class="quick-assign-title">{{ t('teams.quickAssign') }}</div>
                <div class="quick-assign-help">{{ t('teams.quickAssignHelp') }}</div>
              </div>
              <NSpace>
                <NInput
                  v-model:value="quickAssignInput"
                  :placeholder="t('teams.quickAssignPlaceholder')"
                  @keydown.enter.prevent="handleQuickAssign"
                />
                <NButton type="primary" @click="handleQuickAssign">{{ t('teams.quickAssignAction') }}</NButton>
              </NSpace>
            </NCard>

            <div class="task-columns">
              <div v-for="group in [
                { key: 'todo', tasks: todoTasks },
                { key: 'in-progress', tasks: inProgressTasks },
                { key: 'done', tasks: doneTasks },
              ]" :key="group.key" class="task-column">
                <div class="task-column-header">
                  <span>{{ renderTaskSectionTitle(group.key as 'todo' | 'in-progress' | 'done') }}</span>
                  <NTag size="small">{{ group.tasks.length }}</NTag>
                </div>
                <div v-if="group.tasks.length === 0" class="empty-inline">
                  <NText depth="3">{{ t('teams.noTasksInColumn') }}</NText>
                </div>
                <NCard v-for="task in group.tasks" :key="task.id" size="small" class="task-card">
                  <div class="task-title">{{ task.title }}</div>
                  <div v-if="task.owner" class="task-owner">{{ t('teams.ownerLabel') }}: {{ displayRoleName(task.owner) }}</div>
                  <div v-if="task.description" class="task-description">{{ task.description }}</div>
                  <div v-if="task.blockedBy.length" class="task-blocked">{{ t('teams.blockedTasks', { count: task.blockedBy.length }) }}</div>
                  <div v-if="task.runtime?.windowName" class="task-runtime-meta">
                    {{ t('teams.runtimeWindowLabel') }}: {{ task.runtime.windowName }}
                    <span v-if="task.runtime.worktree"> · worktree</span>
                  </div>
                  <NSpace class="task-actions">
                    <NButton
                      v-if="task.status !== 'in-progress' || !task.runtime?.windowName"
                      size="tiny"
                      type="primary"
                      secondary
                      @click="handleDispatchTask(task)"
                    >
                      {{ t('teams.dispatchTask') }}
                    </NButton>
                    <NButton size="tiny" @click="openEditTask(task)">{{ t('common.edit') }}</NButton>
                    <NButton v-if="task.status === 'in-progress'" size="tiny" @click="handleTaskStatus(task, 'done')">{{ t('teams.done') }}</NButton>
                    <NButton v-if="task.status === 'done'" size="tiny" @click="handleTaskStatus(task, 'todo')">{{ t('teams.todo') }}</NButton>
                    <NPopconfirm @positive-click="handleDeleteTask(task)">
                      <template #trigger>
                        <NButton size="tiny" type="error">{{ t('common.delete') }}</NButton>
                      </template>
                      {{ t('teams.confirmDelete') }}
                    </NPopconfirm>
                  </NSpace>
                </NCard>
              </div>
            </div>
          </section>

          <NDivider />

          <section class="detail-section">
            <div class="section-head">
              <div>
                <h3 class="section-title">{{ t('teams.runtimePanel') }}</h3>
                <p class="section-subtitle">{{ t('teams.runtimePanelDesc') }}</p>
              </div>
            </div>
            <div v-if="boardData?.memberOutputs" class="runtime-list">
              <NCard v-for="(data, memberName) in boardData.memberOutputs" :key="memberName" size="small">
                <div class="runtime-head">
                  <span>{{ memberName }}</span>
                  <NTag :type="data.status === 'active' || data.status === 'attached' ? 'success' : 'default'" size="small">
                    {{ data.status }}
                  </NTag>
                </div>
                <div class="runtime-preview">{{ data.output ? data.output.slice(-220) : t('teams.noOutput') }}</div>
              </NCard>
            </div>
            <div v-if="boardData?.taskOutputs?.length" class="runtime-subsection">
              <div class="runtime-subtitle">{{ t('teams.taskRunnerOutputs') }}</div>
              <div class="runtime-list">
                <NCard v-for="taskOutput in boardData.taskOutputs" :key="taskOutput.taskId" size="small">
                  <div class="runtime-head">
                    <span>{{ taskOutput.title }}</span>
                    <NTag :type="taskOutput.status === 'active' || taskOutput.status === 'attached' || taskOutput.status === 'done' ? 'success' : 'default'" size="small">
                      {{ taskOutput.status }}
                    </NTag>
                  </div>
                  <div class="runtime-meta">
                    <span v-if="taskOutput.owner">{{ t('teams.ownerLabel') }}: {{ displayRoleName(taskOutput.owner) }}</span>
                    <span v-if="taskOutput.windowName">{{ t('teams.runtimeWindowLabel') }}: {{ taskOutput.windowName }}</span>
                    <span v-if="taskOutput.worktree">worktree</span>
                    <span v-if="taskOutput.workspacePath">{{ t('teams.workspacePath') }}: {{ taskOutput.workspacePath }}</span>
                  </div>
                  <div class="runtime-tags">
                    <NTag v-if="taskOutput.awaitingInput" type="warning" size="small">{{ t('teams.awaitingInput') }}</NTag>
                    <NTag v-if="taskOutput.checkpointPending" type="info" size="small">{{ t('teams.checkpointPending') }}</NTag>
                    <NTag v-if="!taskOutput.live" size="small">{{ t('teams.savedResult') }}</NTag>
                  </div>

                  <div v-if="taskOutput.artifacts?.length" class="artifact-section">
                    <div class="artifact-section-title">{{ t('teams.artifactOutputs') }}</div>
                    <div class="artifact-grid">
                      <div v-for="artifact in taskOutput.artifacts" :key="artifact.path" class="artifact-card">
                        <div class="artifact-card-head">
                          <div class="artifact-name">{{ artifact.name }}</div>
                          <NTag size="small">{{ artifactKindLabel(artifact) }}</NTag>
                        </div>
                        <div class="artifact-meta">
                          <span>{{ formatBytes(artifact.size) }}</span>
                          <span>{{ formatTime(artifact.modifiedAt) }}</span>
                        </div>
                        <img
                          v-if="artifact.kind === 'image'"
                          :src="buildArtifactUrl(artifact.path)"
                          :alt="artifact.name"
                          class="artifact-image"
                        />
                        <video
                          v-else-if="artifact.kind === 'video'"
                          :src="buildArtifactUrl(artifact.path)"
                          controls
                          playsinline
                          class="artifact-video"
                        />
                        <audio
                          v-else-if="artifact.kind === 'audio'"
                          :src="buildArtifactUrl(artifact.path)"
                          controls
                          class="artifact-audio"
                        />
                        <MarkdownRenderer
                          v-else-if="artifact.previewText && isMarkdownArtifact(artifact)"
                          :content="artifact.previewText"
                        />
                        <pre v-else-if="artifact.previewText" class="artifact-text-preview">{{ artifact.previewText }}</pre>
                        <div class="artifact-actions">
                          <a :href="buildArtifactUrl(artifact.path)" target="_blank" rel="noreferrer">{{ t('teams.openArtifact') }}</a>
                          <a :href="buildArtifactUrl(artifact.path, true)" target="_blank" rel="noreferrer">{{ t('teams.downloadArtifact') }}</a>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div class="runtime-output-section">
                    <div class="artifact-section-title">{{ t('teams.runtimeTranscript') }}</div>
                    <pre class="runtime-log">{{ taskOutput.output || t('teams.noOutput') }}</pre>
                  </div>

                  <div v-if="taskOutput.live" class="runtime-reply-box">
                    <div class="artifact-section-title">{{ t('teams.runtimeReply') }}</div>
                    <NInput
                      v-model:value="taskReplyDrafts[taskOutput.taskId]"
                      type="textarea"
                      :rows="2"
                      :placeholder="t('teams.runtimeReplyPlaceholder')"
                    />
                    <NSpace justify="end">
                      <NButton
                        v-if="taskOutput.awaitingInput"
                        size="small"
                        tertiary
                        :loading="Boolean(taskReplyLoading[taskOutput.taskId])"
                        @click="handleSendTaskReply(taskOutput.taskId, '')"
                      >
                        {{ t('teams.sendEmptyReply') }}
                      </NButton>
                      <NButton
                        size="small"
                        secondary
                        :loading="Boolean(taskReplyLoading[taskOutput.taskId])"
                        @click="handleSendTaskReply(taskOutput.taskId, t('teams.continueTaskMessage'))"
                      >
                        {{ t('teams.continueTask') }}
                      </NButton>
                      <NButton
                        size="small"
                        type="primary"
                        :loading="Boolean(taskReplyLoading[taskOutput.taskId])"
                        @click="handleSendTaskReply(taskOutput.taskId)"
                      >
                        {{ t('teams.sendTaskReply') }}
                      </NButton>
                    </NSpace>
                  </div>
                </NCard>
              </div>
            </div>
            <div v-if="!boardData?.memberOutputs && !boardData?.taskOutputs?.length" class="empty-inline">
              <NText depth="3">{{ t('teams.noOutput') }}</NText>
            </div>
          </section>
        </div>
      </NDrawerContent>
    </NDrawer>

    <NModal v-model:show="showMemberModal" preset="card" :title="t('teams.addMember')" style="width: 460px; max-width: 92vw;">
      <NForm :model="memberFormData" label-placement="top">
        <NFormItem :label="t('teams.agent')" required>
          <NSelect v-model:value="memberFormData.agentId" :options="agentOptions" filterable :placeholder="t('teams.selectAgent')" />
        </NFormItem>
        <NFormItem :label="t('teams.memberName')" required>
          <NInput v-model:value="memberFormData.name" :placeholder="t('teams.memberNamePlaceholder')" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="showMemberModal = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" @click="handleSaveMember">{{ t('common.add') }}</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="showTaskModal" preset="card" :title="editingTask ? t('teams.editTask') : t('teams.createTask')" style="width: 560px; max-width: 94vw;">
      <NForm :model="taskFormData" label-placement="top">
        <NFormItem :label="t('teams.taskTitle')" required>
          <NInput v-model:value="taskFormData.title" :placeholder="t('teams.taskTitlePlaceholder')" />
        </NFormItem>
        <NFormItem :label="t('teams.taskDescription')">
          <NInput v-model:value="taskFormData.description" :placeholder="t('teams.taskDescriptionPlaceholder')" type="textarea" :rows="3" />
        </NFormItem>
        <NFormItem :label="t('teams.ownerLabel')">
          <NSelect
            v-model:value="taskFormData.owner"
            clearable
            tag
            filterable
            :options="memberNameOptions"
            :placeholder="t('teams.selectOwner')"
          />
        </NFormItem>
        <NFormItem v-if="editingTask" :label="t('agents.statusLabel')">
          <NSelect
            v-model:value="taskFormData.status"
            :options="[
              { label: t('teams.todo'), value: 'todo' },
              { label: t('teams.inProgress'), value: 'in-progress' },
              { label: t('teams.done'), value: 'done' },
            ]"
          />
        </NFormItem>
        <NFormItem :label="t('teams.taskBlockedBy')">
          <NSelect v-model:value="taskFormData.blockedBy" multiple :options="taskBlockedByOptions" :placeholder="t('teams.taskBlockedBy')" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="showTaskModal = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" @click="handleSaveTask">{{ editingTask ? t('common.save') : t('common.create') }}</NButton>
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped lang="scss">
.teams-view {
  height: calc(100 * var(--vh));
  display: flex;
  flex-direction: column;
  padding: 20px;
  gap: 20px;
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}

.header-title {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
}

.header-subtitle {
  margin: 6px 0 0;
  color: var(--text-color-3);
}

.teams-content {
  flex: 1;
  overflow: auto;
}

.quick-start,
.section-block {
  margin-bottom: 20px;
}

.quick-card-primary {
  background: linear-gradient(135deg, rgba(33, 128, 141, 0.12), rgba(97, 114, 243, 0.06));
}

.quick-card-body {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
}

.quick-card-title {
  font-size: 18px;
  font-weight: 700;
  margin-bottom: 6px;
}

.quick-card-text {
  color: var(--text-color-3);
}

.section-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin-bottom: 12px;
}

.section-title {
  margin: 0;
  font-size: 18px;
}

.section-subtitle {
  margin: 6px 0 0;
  color: var(--text-color-3);
}

.template-grid,
.teams-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 16px;
}

.template-header,
.team-card-header,
.member-row,
.runtime-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.template-name,
.team-name,
.drawer-title {
  font-size: 16px;
  font-weight: 700;
}

.team-origin,
.drawer-subtitle,
.task-owner,
.member-agent {
  color: var(--text-color-3);
  font-size: 12px;
}

.template-description,
.team-description,
.task-description,
.runtime-preview {
  color: var(--text-color-2);
  line-height: 1.6;
}

.template-meta,
.team-stats {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 12px 0;
  color: var(--text-color-3);
  font-size: 12px;
}

.template-roles {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.empty-wrap,
.empty-inline {
  padding: 24px 0;
}

.import-layout,
.drawer-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.import-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.import-title,
.preview-label,
.overview-label,
.task-column-header {
  font-weight: 700;
}

.import-help {
  margin: 0;
  color: var(--text-color-3);
}

.mapping-list,
.member-list,
.runtime-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mapping-item {
  display: grid;
  grid-template-columns: 180px 1fr;
  gap: 12px;
  align-items: center;
}

.mapping-role-name,
.member-name,
.task-title {
  font-weight: 600;
}

.mapping-role-hint,
.task-blocked,
.task-runtime-meta,
.runtime-meta {
  color: var(--text-color-3);
  font-size: 12px;
}

.preview-grid,
.overview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
}

.preview-box {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: 12px;
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
}

.overview-value {
  margin-top: 8px;
  font-size: 18px;
  font-weight: 700;
}

.detail-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.quick-assign-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.quick-assign-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.quick-assign-title {
  font-weight: 700;
}

.quick-assign-help {
  color: var(--text-color-3);
  font-size: 12px;
}

.task-columns {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.task-column {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.task-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.runtime-subsection {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.runtime-subtitle {
  font-weight: 700;
}

.runtime-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.runtime-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 8px;
}

.runtime-output-section,
.artifact-section,
.runtime-reply-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.artifact-section-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-color-3);
}

.artifact-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.artifact-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: color-mix(in srgb, var(--card-color) 82%, white 18%);
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.06);
}

.artifact-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.artifact-name {
  font-weight: 600;
  word-break: break-word;
}

.artifact-meta,
.artifact-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
  color: var(--text-color-3);
}

.artifact-actions a {
  color: var(--primary-color);
  text-decoration: none;
}

.artifact-actions a:hover {
  text-decoration: underline;
}

.artifact-image,
.artifact-video {
  width: 100%;
  border-radius: 10px;
  border: 1px solid var(--border-color);
  background: #111827;
  object-fit: contain;
  max-height: 260px;
}

.artifact-audio {
  width: 100%;
}

.artifact-text-preview,
.runtime-log {
  margin: 0;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  background: color-mix(in srgb, var(--card-color) 76%, black 4%);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: auto;
}

.artifact-text-preview {
  max-height: 220px;
}

.runtime-log {
  max-height: 320px;
}

.task-actions {
  margin-top: 4px;
}

@media (max-width: 900px) {
  .page-header,
  .quick-card-body,
  .drawer-header,
  .section-head,
  .mapping-item {
    grid-template-columns: 1fr;
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }

  .task-columns {
    grid-template-columns: 1fr;
  }
}
</style>

<script setup lang="ts">
import { ref, onMounted, computed } from 'vue'
import { useRouter } from 'vue-router'
import {
  NAutoComplete,
  NButton,
  NTag,
  NSpace,
  NModal,
  NForm,
  NFormItem,
  NInput,
  NSwitch,
  NPopconfirm,
  NSpin,
  NEmpty,
  NSelect,
  useMessage,
} from 'naive-ui'
import { useI18n } from 'vue-i18n'
import MarkdownRenderer from '@/components/chat/MarkdownRenderer.vue'
import {
  fetchAgents,
  fetchAgent,
  createAgent,
  updateAgent,
  deleteAgent,
  startAgent,
  stopAgent,
  fetchAgentEditorSections,
  saveAgentEditorSection,
  type AgentInfo,
  type CreateAgentRequest,
  type AgentEditorSection,
} from '@/api/agents'
import { fetchAvailableModels } from '@/api/system'

type AgentStatusFilter = 'all' | AgentInfo['status']

const { t } = useI18n()
const message = useMessage()
const router = useRouter()

const loading = ref(false)
const detailLoading = ref(false)
const sectionSaving = ref(false)
const showModal = ref(false)

const agents = ref<AgentInfo[]>([])
const expandedAgentId = ref<string | null>(null)
const selectedAgent = ref<AgentInfo | null>(null)
const detailSections = ref<AgentEditorSection[]>([])
const editingSection = ref<AgentEditorSection['key'] | null>(null)
const editContent = ref('')
const searchQuery = ref('')
const statusFilter = ref<AgentStatusFilter>('all')
const editingAgent = ref<AgentInfo | null>(null)
const skillsInput = ref('')
const availableModelGroups = ref<Array<{ provider: string; label: string; models: string[] }>>([])

const formData = ref<CreateAgentRequest>({
  name: '',
  description: '',
  category: '',
  model: '',
  provider: '',
  skills: [],
  enabled: true,
  config: {},
})

let detailRequestId = 0

const providerLabelMap = computed(() => new Map(
  availableModelGroups.value.map(group => [group.provider, group.label] as const),
))

const providerOptions = computed(() => {
  const labelCounts = availableModelGroups.value.reduce((acc, group) => {
    acc.set(group.label, (acc.get(group.label) || 0) + 1)
    return acc
  }, new Map<string, number>())

  const options = availableModelGroups.value.map(group => ({
    label: (labelCounts.get(group.label) || 0) > 1
      ? `${group.label} (${group.provider})`
      : group.label,
    value: group.provider,
  }))
  const current = String(formData.value.provider || '').trim()
  if (current && !options.some(option => option.value === current)) {
    options.unshift({
      label: providerLabelMap.value.get(current) || current,
      value: current,
    })
  }
  return options
})

const modelOptions = computed(() => {
  const currentProvider = String(formData.value.provider || '').trim()
  const currentModel = String(formData.value.model || '').trim()
  const providerGroup = availableModelGroups.value.find(group => group.provider === currentProvider)
  const models = providerGroup?.models || []
  const options = models.map(model => ({ label: model, value: model }))
  if (currentModel && !options.some(option => option.value === currentModel)) {
    options.unshift({ label: currentModel, value: currentModel })
  }
  return options
})

const filteredAgents = computed(() => {
  const keyword = searchQuery.value.trim().toLowerCase()
  const rank: Record<AgentInfo['status'], number> = {
    running: 0,
    starting: 1,
    stopped: 2,
    stopping: 3,
  }

  return [...agents.value]
    .filter(agent => statusFilter.value === 'all' || agent.status === statusFilter.value)
    .filter((agent) => {
      if (!keyword) return true
      const haystacks = [
        agent.name,
        agent.description,
        agent.category,
        agent.provider,
        agent.model,
        ...(agent.skills || []),
      ]
      return haystacks.some(value => String(value || '').toLowerCase().includes(keyword))
    })
    .sort((a, b) => (
      rank[a.status] - rank[b.status]
      || Number(b.updated_at || 0) - Number(a.updated_at || 0)
      || a.name.localeCompare(b.name)
    ))
})

const summaryCards = computed(() => ([
  { key: 'total', label: t('agents.totalAgents'), value: agents.value.length },
  {
    key: 'running',
    label: t('agents.status.running'),
    value: agents.value.filter(agent => agent.status === 'running').length,
  },
  {
    key: 'stopped',
    label: t('agents.status.stopped'),
    value: agents.value.filter(agent => agent.status === 'stopped').length,
  },
  { key: 'visible', label: t('agents.visibleAgents'), value: filteredAgents.value.length },
]))

const statusFilters = computed(() => ([
  { key: 'all' as const, label: t('agents.filtersAll'), count: agents.value.length },
  {
    key: 'running' as const,
    label: t('agents.status.running'),
    count: agents.value.filter(agent => agent.status === 'running').length,
  },
  {
    key: 'stopped' as const,
    label: t('agents.status.stopped'),
    count: agents.value.filter(agent => agent.status === 'stopped').length,
  },
  {
    key: 'starting' as const,
    label: t('agents.status.starting'),
    count: agents.value.filter(agent => agent.status === 'starting').length,
  },
  {
    key: 'stopping' as const,
    label: t('agents.status.stopping'),
    count: agents.value.filter(agent => agent.status === 'stopping').length,
  },
]))

const displaySkills = computed(() => {
  const profileSkills = selectedAgent.value?.profile?.skill_bindings || []
  const configuredSkills = selectedAgent.value?.skills || []
  return Array.from(new Set([...configuredSkills, ...profileSkills])).filter(Boolean)
})

const displayTools = computed(() => {
  const profileTools = selectedAgent.value?.profile?.tools || []
  const configuredTools = selectedAgent.value?.tools || []
  return Array.from(new Set([...configuredTools, ...profileTools])).filter(Boolean)
})

const displayMemoryPaths = computed(() => selectedAgent.value?.profile?.memory_paths || [])
const displayResourceCards = computed(() => selectedAgent.value?.profile?.resources || [])
const selectedPlatforms = computed(() => selectedAgent.value ? platformSummary(selectedAgent.value) : [])

const selectedOverviewItems = computed(() => {
  if (!selectedAgent.value) return []
  return [
    { label: t('agents.category'), value: selectedAgent.value.category || t('agents.uncategorized') },
    { label: t('agents.provider'), value: displayProviderName(selectedAgent.value.provider) },
    { label: t('agents.model'), value: selectedAgent.value.model || '-' },
    { label: t('agents.workspace'), value: selectedAgent.value.profile?.workspace_path || selectedAgent.value.workspace || '-' },
  ]
})

onMounted(async () => {
  await Promise.all([
    loadAgents(),
    loadAvailableModels(),
  ])
})

async function loadAgents(preferredId?: string | null) {
  loading.value = true
  try {
    const loadedAgents = await fetchAgents()
    agents.value = loadedAgents

    if (!loadedAgents.length) {
      resetDetailState()
      return
    }

    const nextExpandedId = (
      [preferredId, expandedAgentId.value]
        .filter(Boolean)
        .find(id => loadedAgents.some(agent => agent.id === id))
      || null
    ) as string | null

    if (nextExpandedId) {
      await openAgentDetail(nextExpandedId, true)
    } else {
      resetDetailState()
    }
  } catch (err: any) {
    console.error('Failed to load agents:', err)
    message.error(err.message || t('agents.loadFailed'))
  } finally {
    loading.value = false
  }
}

async function loadAvailableModels() {
  try {
    const result = await fetchAvailableModels()
    availableModelGroups.value = result.groups.map(group => ({
      provider: group.provider,
      label: group.label,
      models: group.models,
    }))
  } catch (err) {
    console.error('Failed to load available models for agents:', err)
  }
}

function resetForm() {
  skillsInput.value = ''
  formData.value = {
    name: '',
    description: '',
    category: '',
    model: '',
    provider: '',
    skills: [],
    enabled: true,
    config: {},
  }
}

function resetDetailState() {
  expandedAgentId.value = null
  selectedAgent.value = null
  detailSections.value = []
  editingSection.value = null
  editContent.value = ''
  detailLoading.value = false
}

function updateAgentInList(agent: AgentInfo) {
  agents.value = agents.value.map(item => item.id === agent.id ? agent : item)
}

function handleCreate() {
  editingAgent.value = null
  resetForm()
  showModal.value = true
}

function handleEdit(agent: AgentInfo) {
  editingAgent.value = agent
  skillsInput.value = (agent.skills || []).join(', ')
  formData.value = {
    name: agent.name,
    description: agent.description || '',
    category: agent.category || '',
    model: agent.model || '',
    provider: agent.provider || '',
    skills: agent.skills || [],
    enabled: agent.enabled,
    config: agent.config || {},
  }
  showModal.value = true
}

function handleModalClose() {
  showModal.value = false
}

async function handleModalSave() {
  if (!formData.value.name?.trim()) {
    message.warning(t('agents.nameRequired'))
    return
  }

  if (!formData.value.provider?.trim()) {
    message.warning(t('agents.providerRequired'))
    return
  }

  if (!formData.value.model?.trim()) {
    message.warning(t('agents.modelRequired'))
    return
  }

  try {
    const data = {
      ...formData.value,
      name: formData.value.name.trim(),
      description: String(formData.value.description || '').trim(),
      category: String(formData.value.category || '').trim() || t('agents.defaultCategoryValue'),
      provider: String(formData.value.provider || '').trim(),
      model: String(formData.value.model || '').trim(),
      skills: skillsInput.value.split(',').map(item => item.trim()).filter(Boolean),
    }

    let savedAgent: AgentInfo
    if (editingAgent.value) {
      savedAgent = await updateAgent(editingAgent.value.id, data)
      message.success(
        savedAgent.status === 'starting'
          ? t('agents.agentHotReloaded')
          : t('agents.agentUpdated'),
      )
    } else {
      savedAgent = await createAgent(data)
      message.success(t('agents.agentCreated'))
    }

    await loadAgents(savedAgent.id)
    handleModalClose()
  } catch (err: any) {
    console.error('Failed to save agent:', err)
    message.error(err.message || t('agents.saveFailed'))
  }
}

async function handleDelete(id: string) {
  try {
    await deleteAgent(id)
    message.success(t('agents.agentDeleted'))
    await loadAgents(expandedAgentId.value === id ? null : expandedAgentId.value)
  } catch (err: any) {
    console.error('Failed to delete agent:', err)
    message.error(err.message || t('agents.deleteFailed'))
  }
}

async function handleStart(id: string) {
  try {
    await startAgent(id)
    message.success(t('agents.started'))
    await loadAgents(id)
  } catch (err: any) {
    console.error('Failed to start agent:', err)
    message.error(err.message || t('agents.startFailed'))
  }
}

async function handleStop(id: string) {
  try {
    await stopAgent(id)
    message.success(t('agents.stopped'))
    await loadAgents(id)
  } catch (err: any) {
    console.error('Failed to stop agent:', err)
    message.error(err.message || t('agents.stopFailed'))
  }
}

async function toggleAgentDetail(id: string) {
  if (expandedAgentId.value === id) {
    resetDetailState()
    return
  }
  await openAgentDetail(id, true)
}

async function openAgentDetail(id: string, force: boolean = false) {
  const agent = agents.value.find(item => item.id === id)
  if (!agent) return
  if (!force && expandedAgentId.value === id) return

  expandedAgentId.value = id
  selectedAgent.value = agent
  detailSections.value = []
  editingSection.value = null
  editContent.value = ''
  detailLoading.value = true

  const requestId = ++detailRequestId

  try {
    const [agentDetail, sections] = await Promise.all([
      fetchAgent(id),
      fetchAgentEditorSections(id),
    ])

    if (requestId !== detailRequestId || expandedAgentId.value !== id) return

    selectedAgent.value = agentDetail
    detailSections.value = sections
    updateAgentInList(agentDetail)
  } catch (err: any) {
    if (requestId !== detailRequestId) return
    console.error('Failed to load agent detail:', err)
    message.error(err.message || t('agents.loadDetailFailed'))
  } finally {
    if (requestId === detailRequestId && expandedAgentId.value === id) {
      detailLoading.value = false
    }
  }
}

function startEditSection(section: AgentEditorSection) {
  if (!section.editable) return
  editingSection.value = section.key
  editContent.value = section.content || ''
}

function cancelEditSection() {
  editingSection.value = null
  editContent.value = ''
}

async function handleSaveSection() {
  if (!selectedAgent.value || !editingSection.value) return

  sectionSaving.value = true
  try {
    const result = await saveAgentEditorSection(selectedAgent.value.id, editingSection.value, editContent.value)
    selectedAgent.value = result.agent
    detailSections.value = detailSections.value.map(section => (
      section.key === result.section.key ? result.section : section
    ))
    updateAgentInList(result.agent)
    editingSection.value = null
    editContent.value = ''
    message.success(t('agents.sectionSaved'))
  } catch (err: any) {
    console.error('Failed to save agent section:', err)
    message.error(err.message || t('agents.sectionSaveFailed'))
  } finally {
    sectionSaving.value = false
  }
}

function formatTimestamp(ts: number | undefined): string {
  if (!ts) return '-'
  return new Date(ts).toLocaleString()
}

function formatSectionTime(ts: number | null | undefined): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function statusType(status: AgentInfo['status']) {
  if (status === 'running') return 'success'
  if (status === 'starting' || status === 'stopping') return 'warning'
  return 'default'
}

function statusLabel(status: AgentInfo['status']) {
  return t(`agents.status.${status}`)
}

function platformSummary(agent: AgentInfo): string[] {
  return Object.entries(agent.platform_configs || {})
    .filter(([, cfg]) => {
      const credentials = cfg?.credentials || {}
      const settings = cfg?.settings || {}
      return Object.keys(credentials).length > 0 || Object.keys(settings).length > 0
    })
    .map(([platform]) => platform)
}

function platformTagLabel(platform: string) {
  const labels: Record<string, string> = {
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
  return labels[platform] || platform
}

function displayProviderName(provider: string | null | undefined) {
  const normalized = String(provider || '').trim()
  if (!normalized) return '-'
  return providerLabelMap.value.get(normalized) || normalized
}

function agentModelLine(agent: AgentInfo) {
  return [displayProviderName(agent.provider), agent.model].filter(Boolean).join(' · ') || '-'
}

function previewSkills(agent: AgentInfo) {
  return (agent.skills || []).slice(0, 3)
}

function extraSkillCount(agent: AgentInfo) {
  return Math.max((agent.skills || []).length - 3, 0)
}

function isExpanded(id: string) {
  return expandedAgentId.value === id
}
</script>

<template>
  <div class="agents-view">
    <header class="page-header">
      <div class="page-header-copy">
        <h2 class="header-title">{{ t('agents.title') }}</h2>
        <p class="header-subtitle">{{ t('agents.subtitle') }}</p>
      </div>
      <NSpace class="page-header-actions">
        <NButton size="small" :loading="loading" @click="loadAgents(expandedAgentId)">{{ t('common.refresh') }}</NButton>
        <NButton type="primary" size="small" @click="handleCreate">{{ t('agents.createAgent') }}</NButton>
      </NSpace>
    </header>

    <div class="agents-content">
      <NSpin :show="loading && !agents.length">
        <div v-if="agents.length === 0" class="empty-wrap">
          <NEmpty :description="t('agents.noAgents')">
            <template #extra>
              <NButton type="primary" @click="handleCreate">{{ t('agents.createFirst') }}</NButton>
            </template>
          </NEmpty>
        </div>

        <template v-else>
          <div class="metrics-grid">
            <div v-for="card in summaryCards" :key="card.key" class="metric-card">
              <span class="metric-label">{{ card.label }}</span>
              <strong class="metric-value">{{ card.value }}</strong>
            </div>
          </div>

          <section class="toolbar-card">
            <div class="panel-header">
              <div class="panel-header-box">
                <div class="panel-title">{{ t('agents.listTitle') }}</div>
                <div class="panel-subtitle">{{ t('agents.resultsCount', { count: filteredAgents.length }) }}</div>
              </div>
            </div>

            <div class="toolbar-controls">
              <NInput
                v-model:value="searchQuery"
                clearable
                class="toolbar-search"
                :placeholder="t('agents.searchPlaceholder')"
              />

              <div class="filter-row">
                <button
                  v-for="filter in statusFilters"
                  :key="filter.key"
                  type="button"
                  class="filter-chip"
                  :class="{ active: statusFilter === filter.key }"
                  @click="statusFilter = filter.key"
                >
                  <span>{{ filter.label }}</span>
                  <span class="filter-chip-count">{{ filter.count }}</span>
                </button>
              </div>
            </div>
          </section>

          <div v-if="filteredAgents.length" class="agent-list-stack">
            <article
              v-for="agent in filteredAgents"
              :key="agent.id"
              class="agent-list-card"
              :class="{ expanded: isExpanded(agent.id) }"
            >
              <div class="agent-card-head">
                <div class="agent-card-main">
                  <div class="agent-card-title-row">
                    <div class="agent-card-title-group">
                      <h3 class="agent-card-title">{{ agent.name }}</h3>
                      <div class="agent-card-model">{{ agentModelLine(agent) }}</div>
                    </div>
                    <NTag size="small" :type="statusType(agent.status)">
                      {{ statusLabel(agent.status) }}
                    </NTag>
                  </div>

                  <p class="agent-card-description">
                    {{ agent.description || t('agents.noDescription') }}
                  </p>

                  <div class="agent-card-meta">
                    <span class="meta-pill">{{ agent.category || t('agents.uncategorized') }}</span>
                    <span
                      v-for="skill in previewSkills(agent)"
                      :key="skill"
                      class="meta-pill"
                    >
                      {{ skill }}
                    </span>
                    <span v-if="extraSkillCount(agent) > 0" class="meta-pill">
                      +{{ extraSkillCount(agent) }}
                    </span>
                  </div>
                </div>

                <div class="agent-card-actions">
                  <NButton
                    size="small"
                    type="primary"
                    secondary
                    @click="router.push({ name: 'agent-chat', params: { id: agent.id } })"
                  >
                    {{ t('agents.chatWithAgent') }}
                  </NButton>
                  <NButton
                    size="small"
                    @click="handleEdit(agent)"
                    :disabled="agent.readOnly"
                  >
                    {{ t('agents.configuration') }}
                  </NButton>
                  <NButton
                    v-if="agent.status === 'running'"
                    size="small"
                    @click="handleStop(agent.id)"
                    :disabled="agent.readOnly"
                  >
                    {{ t('agents.actions.stop') }}
                  </NButton>
                  <NButton
                    v-else
                    size="small"
                    @click="handleStart(agent.id)"
                    :disabled="agent.readOnly || agent.status !== 'stopped'"
                  >
                    {{ t('agents.actions.start') }}
                  </NButton>
                  <NButton
                    size="small"
                    @click="toggleAgentDetail(agent.id)"
                  >
                    {{ isExpanded(agent.id) ? t('agents.collapseDetails') : t('agents.expandDetails') }}
                  </NButton>
                  <NPopconfirm v-if="!agent.readOnly" @positive-click="handleDelete(agent.id)">
                    <template #trigger>
                      <NButton size="small" type="error">{{ t('common.delete') }}</NButton>
                    </template>
                    {{ t('agents.confirmDelete') }}
                  </NPopconfirm>
                </div>
              </div>

              <div class="agent-summary-grid">
                <div class="summary-card">
                  <span class="summary-label">{{ t('agents.category') }}</span>
                  <strong>{{ agent.category || t('agents.uncategorized') }}</strong>
                </div>
                <div class="summary-card">
                  <span class="summary-label">{{ t('agents.provider') }}</span>
                  <strong>{{ displayProviderName(agent.provider) }}</strong>
                </div>
                <div class="summary-card">
                  <span class="summary-label">{{ t('agents.model') }}</span>
                  <strong>{{ agent.model || '-' }}</strong>
                </div>
                <div class="summary-card">
                  <span class="summary-label">{{ t('agents.platformsConfigured') }}</span>
                  <strong>{{ platformSummary(agent).length }}</strong>
                </div>
              </div>

              <div v-if="isExpanded(agent.id)" class="agent-expanded-panel">
                <NSpin :show="detailLoading">
                  <div v-if="selectedAgent" class="expanded-layout">
                    <div class="expanded-main expanded-shell-card">
                      <div class="expanded-main-header">
                        <div class="panel-title">{{ t('agents.systemPrompt') }}</div>
                      </div>

                      <div class="editor-section-list">
                        <div
                          v-for="section in detailSections"
                          :key="section.key"
                          class="editor-section-card"
                        >
                          <div class="section-header">
                            <div class="section-header-main">
                              <strong>{{ section.label }}</strong>
                              <div v-if="section.path" class="file-path">{{ section.path }}</div>
                            </div>
                            <NSpace>
                              <span v-if="section.mtime" class="section-time">
                                {{ formatSectionTime(section.mtime) }}
                              </span>
                              <NButton
                                v-if="section.editable && editingSection !== section.key"
                                size="tiny"
                                @click="startEditSection(section)"
                              >
                                {{ t('common.edit') }}
                              </NButton>
                            </NSpace>
                          </div>

                          <div v-if="editingSection === section.key">
                            <div class="section-editor-shell">
                              <NInput
                                v-model:value="editContent"
                                type="textarea"
                                :autosize="{ minRows: 10, maxRows: 20 }"
                              />
                              <NSpace class="editor-actions">
                                <NButton
                                  size="small"
                                  type="primary"
                                  :loading="sectionSaving"
                                  @click="handleSaveSection"
                                >
                                  {{ t('common.save') }}
                                </NButton>
                                <NButton size="small" @click="cancelEditSection">
                                  {{ t('common.cancel') }}
                                </NButton>
                              </NSpace>
                            </div>
                          </div>

                          <div v-else class="section-content markdown-body">
                            <MarkdownRenderer
                              v-if="section.content"
                              :content="section.content"
                            />
                            <div v-else class="section-empty">
                              {{ t('agents.emptySection') }}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <aside class="expanded-side expanded-shell-card">
                      <div class="info-card">
                        <div class="info-card-title">{{ t('agents.detectedSkills') }}</div>
                        <div class="info-card-body">
                          <div v-if="displaySkills.length" class="tag-wrap">
                            <NTag v-for="skill in displaySkills" :key="skill" size="small">
                              {{ skill }}
                            </NTag>
                          </div>
                          <p v-else class="info-empty">{{ t('agents.noSkillsBound') }}</p>
                        </div>
                      </div>

                      <div class="info-card">
                        <div class="info-card-title">{{ t('agents.quickInfo') }}</div>
                        <div class="info-card-body info-list">
                          <div
                            v-for="item in selectedOverviewItems"
                            :key="item.label"
                            class="info-line"
                          >
                            <span>{{ item.label }}</span>
                            <strong>{{ item.value }}</strong>
                          </div>
                          <div class="info-line">
                            <span>{{ t('agents.profileSource') }}</span>
                            <strong>{{ selectedAgent.profile?.source || '-' }}</strong>
                          </div>
                          <div class="info-line">
                            <span>{{ t('agents.managementMode') }}</span>
                            <strong>{{ selectedAgent.readOnly ? t('agents.readOnlyManaged') : t('agents.userManaged') }}</strong>
                          </div>
                          <div class="info-line">
                            <span>{{ t('agents.createdAt') }}</span>
                            <strong>{{ formatTimestamp(selectedAgent.created_at) }}</strong>
                          </div>
                          <div class="info-line">
                            <span>{{ t('agents.updatedAt') }}</span>
                            <strong>{{ formatTimestamp(selectedAgent.updated_at) }}</strong>
                          </div>
                        </div>
                      </div>

                      <div class="info-card">
                        <div class="info-card-title">{{ t('agents.memoryPaths') }}</div>
                        <div class="info-card-body">
                          <div v-if="displayMemoryPaths.length" class="tag-wrap">
                            <NTag v-for="path in displayMemoryPaths" :key="path" size="small">
                              {{ path }}
                            </NTag>
                          </div>
                          <p v-else class="info-empty">{{ t('agents.noMemoryPaths') }}</p>
                        </div>
                      </div>

                      <div class="info-card">
                        <div class="info-card-title">{{ t('agents.tools') }}</div>
                        <div class="info-card-body">
                          <div v-if="displayTools.length" class="tag-wrap">
                            <NTag v-for="tool in displayTools" :key="tool" size="small">
                              {{ tool }}
                            </NTag>
                          </div>
                          <p v-else class="info-empty">{{ t('agents.noToolsBound') }}</p>
                        </div>
                      </div>

                      <div class="info-card">
                        <div class="info-card-title">{{ t('agents.platformsConfigured') }}</div>
                        <div class="info-card-body">
                          <div v-if="selectedPlatforms.length" class="tag-wrap">
                            <NTag
                              v-for="platform in selectedPlatforms"
                              :key="platform"
                              size="small"
                              round
                            >
                              {{ platformTagLabel(platform) }}
                            </NTag>
                          </div>
                          <p v-else class="info-empty">{{ t('agents.noPlatformsConfigured') }}</p>
                        </div>
                      </div>

                      <div class="info-card">
                        <div class="info-card-title">{{ t('agents.resources') }}</div>
                        <div class="info-card-body">
                          <div v-if="displayResourceCards.length" class="tag-wrap">
                            <NTag v-for="resource in displayResourceCards" :key="resource.key" size="small">
                              {{ resource.label }}
                            </NTag>
                          </div>
                          <p v-else class="info-empty">{{ t('common.noData') }}</p>
                        </div>
                      </div>
                    </aside>
                  </div>
                </NSpin>
              </div>
            </article>
          </div>

          <div v-else class="list-empty card-empty">
            <NEmpty :description="t('agents.noMatchingAgents')" />
          </div>
        </template>
      </NSpin>
    </div>

    <NModal
      v-model:show="showModal"
      preset="card"
      :title="editingAgent ? t('agents.editAgent') : t('agents.createAgent')"
      style="width: 560px; max-width: 94vw;"
    >
      <NForm :model="formData" label-placement="top">
        <NFormItem :label="t('agents.name')" required>
          <NInput v-model:value="formData.name" :placeholder="t('agents.namePlaceholder')" />
        </NFormItem>
        <NFormItem :label="t('agents.description')">
          <NInput
            v-model:value="formData.description"
            :placeholder="t('agents.descriptionPlaceholder')"
            type="textarea"
            :rows="3"
          />
        </NFormItem>
        <NFormItem :label="t('agents.category')">
          <NInput v-model:value="formData.category" :placeholder="t('agents.categoryPlaceholder')" />
        </NFormItem>
        <NFormItem :label="t('agents.provider')" required>
          <NSelect
            v-model:value="formData.provider"
            :options="providerOptions"
            :placeholder="t('agents.providerPlaceholder')"
            filterable
          />
        </NFormItem>
        <NFormItem :label="t('agents.model')" required>
          <NAutoComplete
            v-model:value="formData.model"
            :options="modelOptions"
            :placeholder="t('agents.modelPlaceholder')"
          />
        </NFormItem>
        <NFormItem :label="t('agents.skills')">
          <NInput v-model:value="skillsInput" :placeholder="t('agents.skillsPlaceholder')" />
        </NFormItem>
        <NFormItem :label="t('agents.enabled')">
          <NSwitch v-model:value="formData.enabled" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="handleModalClose">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" @click="handleModalSave">
            {{ editingAgent ? t('common.save') : t('common.create') }}
          </NButton>
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped lang="scss">
@mixin surface-frame($shadow: 0 12px 28px rgba(15, 23, 42, 0.05)) {
  border: 1px solid var(--n-border-color);
  box-shadow:
    $shadow,
    inset 0 1px 0 rgba(255, 255, 255, 0.03);
}

.agents-view {
  height: calc(100 * var(--vh));
  display: flex;
  flex-direction: column;
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  padding: 20px 20px 0;
}

.page-header-copy {
  min-width: 0;
  flex: 1;
  padding: 14px 16px;
  border-radius: 20px;
  background: var(--n-card-color);
  @include surface-frame(0 12px 28px rgba(15, 23, 42, 0.045));
}

.page-header-actions {
  padding: 10px 12px;
  border-radius: 18px;
  background: var(--n-card-color);
  @include surface-frame(0 12px 28px rgba(15, 23, 42, 0.04));
}

.header-title {
  margin: 0;
}

.header-subtitle {
  margin: 6px 0 0;
  color: var(--n-text-color-3);
  line-height: 1.6;
  max-width: 760px;
}

.agents-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px;
  overflow: auto;
}

.empty-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 320px;
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.metric-card,
.toolbar-card,
.agent-list-card,
.editor-section-card,
.info-card,
.summary-card {
  @include surface-frame();
  background: var(--n-card-color);
}

.metric-card {
  border-radius: 18px;
  padding: 14px 16px;
  display: grid;
  gap: 6px;
}

.metric-label,
.summary-label,
.panel-subtitle,
.agent-card-model,
.section-time,
.file-path,
.info-empty {
  color: var(--n-text-color-3);
}

.metric-label,
.summary-label,
.panel-subtitle,
.agent-card-model,
.section-time,
.file-path,
.meta-pill {
  font-size: 12px;
}

.metric-value {
  font-size: 28px;
  line-height: 1;
}

.toolbar-card {
  border-radius: 20px;
  padding: 16px;
  display: grid;
  gap: 12px;
}

.toolbar-controls {
  display: grid;
  gap: 12px;
  padding: 12px;
  border-radius: 16px;
  background: var(--n-color-embedded);
  @include surface-frame(0 10px 24px rgba(15, 23, 42, 0.04));
}

.toolbar-search {
  max-width: 520px;
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.panel-header-box {
  min-width: 0;
  padding: 10px 12px;
  border-radius: 16px;
  background: var(--n-color-embedded);
  @include surface-frame(0 10px 22px rgba(15, 23, 42, 0.035));
}

.panel-title {
  font-size: 14px;
  font-weight: 600;
}

.filter-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px;
  border-radius: 14px;
  background: var(--n-card-color);
  @include surface-frame(0 8px 20px rgba(15, 23, 42, 0.035));
}

.filter-chip {
  border: 1px solid var(--n-border-color);
  background: var(--n-color-embedded);
  color: var(--n-text-color-2);
  border-radius: 999px;
  padding: 7px 12px;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  transition: all 0.2s ease;
}

.filter-chip.active {
  border-color: var(--n-primary-color);
  color: var(--n-primary-color);
  background: var(--n-primary-color-suppl);
}

.filter-chip-count {
  opacity: 0.72;
}

.agent-list-stack {
  display: grid;
  gap: 12px;
}

.agent-list-card {
  border-radius: 24px;
  padding: 16px;
  display: grid;
  gap: 14px;
  transition: all 0.2s ease;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.02), transparent 28%),
    var(--n-card-color);
  box-shadow:
    0 14px 34px rgba(15, 23, 42, 0.06),
    inset 0 1px 0 rgba(255, 255, 255, 0.03);
}

.agent-list-card.expanded {
  border-color: var(--n-primary-color);
  box-shadow:
    0 18px 48px rgba(15, 23, 42, 0.06),
    inset 0 0 0 1px rgba(56, 132, 255, 0.08);
}

.agent-card-head,
.section-header {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: flex-start;
}

.agent-card-head {
  padding: 16px;
  border-radius: 20px;
  background: var(--n-color-embedded);
  @include surface-frame(0 10px 24px rgba(15, 23, 42, 0.04));
}

.agent-card-main,
.section-header-main {
  min-width: 0;
  flex: 1;
}

.agent-card-title-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}

.agent-card-title-group {
  min-width: 0;
}

.agent-card-title {
  margin: 0;
  font-size: 20px;
  line-height: 1.2;
}

.agent-card-model {
  margin-top: 6px;
}

.agent-card-description {
  margin: 12px 0 0;
  line-height: 1.6;
  color: var(--n-text-color-2);
}

.agent-card-meta,
.agent-card-actions,
.tag-wrap,
.editor-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.agent-card-meta {
  margin-top: 12px;
}

.meta-pill {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--n-color-embedded);
  border: 1px solid var(--n-border-color);
  color: var(--n-text-color-2);
}

.agent-card-actions {
  justify-content: flex-end;
  align-content: flex-start;
  padding: 10px 12px;
  border-radius: 16px;
  background: var(--n-card-color);
  @include surface-frame(0 10px 24px rgba(15, 23, 42, 0.04));
}

.agent-summary-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  padding: 12px;
  border-radius: 20px;
  background: var(--n-color-embedded);
  @include surface-frame(0 10px 24px rgba(15, 23, 42, 0.04));
}

.summary-card {
  border-radius: 18px;
  padding: 12px 14px;
  display: grid;
  gap: 8px;
  background: var(--n-card-color);
}

.summary-card strong {
  line-height: 1.4;
  word-break: break-word;
}

.agent-expanded-panel {
  padding: 14px;
  border-radius: 22px;
  background: var(--n-color-embedded);
  @include surface-frame(0 16px 36px rgba(15, 23, 42, 0.05));
}

.expanded-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.7fr) 320px;
  gap: 12px;
  align-items: start;
}

.expanded-main,
.expanded-side {
  min-width: 0;
}

.expanded-shell-card {
  padding: 14px;
  border-radius: 20px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.02), transparent 30%),
    var(--n-card-color);
  @include surface-frame(0 12px 28px rgba(15, 23, 42, 0.045));
}

.expanded-main {
  display: grid;
  gap: 10px;
}

.expanded-side {
  display: grid;
  gap: 10px;
  align-content: start;
}

.expanded-main-header {
  padding: 8px 10px;
  border-radius: 14px;
  background: var(--n-color-embedded);
  @include surface-frame(0 10px 22px rgba(15, 23, 42, 0.035));
}

.editor-section-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  align-items: start;
}

.editor-section-card,
.info-card {
  border-radius: 16px;
  padding: 10px 12px;
  background: var(--n-card-color);
  box-shadow:
    0 10px 24px rgba(15, 23, 42, 0.04),
    inset 0 1px 0 rgba(255, 255, 255, 0.03);
}

.editor-section-card {
  display: flex;
  flex-direction: column;
  align-self: start;
}

.info-card {
  display: flex;
  flex-direction: column;
  height: 220px;
  min-height: 220px;
  overflow: hidden;
}

.section-header {
  padding: 8px 10px;
  border-radius: 12px;
  background: var(--n-color-embedded);
  @include surface-frame(0 8px 20px rgba(15, 23, 42, 0.03));
}

.section-content {
  max-height: 380px;
  overflow: auto;
  margin-top: 8px;
  padding: 10px;
  border-radius: 12px;
  background: var(--n-color-embedded);
  @include surface-frame(0 8px 20px rgba(15, 23, 42, 0.03));
}

.section-editor-shell {
  margin-top: 8px;
  padding: 10px;
  border-radius: 12px;
  background: var(--n-color-embedded);
  @include surface-frame(0 8px 20px rgba(15, 23, 42, 0.03));
}

.section-empty {
  padding: 10px;
  border-radius: 12px;
  background: var(--n-color-embedded);
  border: 1px dashed var(--n-border-color);
  color: var(--n-text-color-3);
  box-shadow:
    0 8px 20px rgba(15, 23, 42, 0.025),
    inset 0 1px 0 rgba(255, 255, 255, 0.02);
}

.editor-actions {
  margin-top: 8px;
}

.file-path {
  margin-top: 6px;
  word-break: break-all;
}

.info-card-title {
  margin: 0 0 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--n-border-color);
  font-size: 12px;
  font-weight: 600;
}

.info-card-body {
  display: grid;
  gap: 8px;
  flex: 1;
  min-height: 0;
  overflow: auto;
  align-content: start;
  padding: 8px;
  border-radius: 12px;
  background: var(--n-color-embedded);
  @include surface-frame(0 8px 20px rgba(15, 23, 42, 0.03));
}

.info-card .tag-wrap {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.info-list {
  gap: 6px;
}

.info-line {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
  padding: 8px 10px;
  border-radius: 12px;
  background: var(--n-color-embedded);
  font-size: 12px;
  @include surface-frame(0 8px 20px rgba(15, 23, 42, 0.028));
}

.info-line:last-child {
  margin-bottom: 0;
}

.info-line strong {
  text-align: right;
  word-break: break-word;
}

.info-empty {
  margin: 0;
  line-height: 1.5;
}

.list-empty {
  padding: 24px;
}

.card-empty {
  border-radius: 20px;
  border: 1px dashed var(--n-border-color);
  background: var(--n-color-embedded);
  box-shadow:
    0 12px 28px rgba(15, 23, 42, 0.035),
    inset 0 1px 0 rgba(255, 255, 255, 0.02);
}

@media (max-width: 1200px) {
  .expanded-layout {
    grid-template-columns: 1fr;
  }

  .expanded-side {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 960px) {
  .page-header,
  .agent-card-head,
  .section-header {
    display: grid;
    grid-template-columns: 1fr;
  }

  .metrics-grid,
  .agent-summary-grid,
  .expanded-side {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .editor-section-list {
    grid-template-columns: 1fr;
  }

  .agent-card-actions {
    justify-content: flex-start;
  }
}

@media (max-width: 640px) {
  .metrics-grid,
  .agent-summary-grid,
  .expanded-side {
    grid-template-columns: 1fr;
  }

  .toolbar-card,
  .agent-list-card {
    padding: 14px;
  }

  .agent-card-title {
    font-size: 18px;
  }
}
</style>

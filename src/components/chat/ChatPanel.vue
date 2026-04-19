<script setup lang="ts">
import { renameSession } from '@/api/sessions'
import { fetchAgents, type AgentInfo } from '@/api/agents'
import { useChatStore, type Session } from '@/stores/chat'
import { NButton, NDropdown, NInput, NModal, NPopconfirm, NTooltip, useMessage } from 'naive-ui'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import ChatInput from './ChatInput.vue'
import MessageList from './MessageList.vue'

const chatStore = useChatStore()
const message = useMessage()
const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const showSessions = ref(true)
let mobileQuery: MediaQueryList | null = null
const agents = ref<AgentInfo[]>([])
const agentsLoading = ref(false)
const agentsError = ref('')
const showAgentDirectory = ref(true)
const agentSearch = ref('')
const AGENT_GROUPS_STORAGE_KEY = 'hermes_collapsed_agent_groups'
const collapsedAgentGroups = ref<Set<string>>(new Set(JSON.parse(localStorage.getItem(AGENT_GROUPS_STORAGE_KEY) || '[]')))

async function handleSessionClick(session: Session) {
  if (chatStore.activeSessionId === session.id) {
    if (mobileQuery?.matches) showSessions.value = false
    return
  }

  const targetRoute = session.agentId
    ? { name: 'agent-chat' as const, params: { id: session.agentId } }
    : { name: 'chat' as const }

  const currentAgentRouteId = route.name === 'agent-chat' ? String(route.params.id || '') : ''
  const targetAgentId = session.agentId || ''
  const routeAlreadyMatched =
    (targetRoute.name === 'chat' && route.name === 'chat')
    || (targetRoute.name === 'agent-chat' && route.name === 'agent-chat' && currentAgentRouteId === targetAgentId)

  if (!routeAlreadyMatched) {
    await router.push(targetRoute)
  }

  await chatStore.switchSession(session.id)
  if (mobileQuery?.matches) showSessions.value = false
}

function handleMobileChange(e: MediaQueryListEvent | MediaQueryList) {
  if (e.matches && showSessions.value) {
    showSessions.value = false
  }
}

onMounted(() => {
  mobileQuery = window.matchMedia('(max-width: 768px)')
  handleMobileChange(mobileQuery)
  mobileQuery.addEventListener('change', handleMobileChange)
  loadAgents()
})

onUnmounted(() => {
  mobileQuery?.removeEventListener('change', handleMobileChange)
})
const showRenameModal = ref(false)
const renameValue = ref('')
const renameSessionId = ref<string | null>(null)
const renameInputRef = ref<InstanceType<typeof NInput> | null>(null)
const collapsedGroups = ref<Set<string>>(new Set(JSON.parse(localStorage.getItem('hermes_collapsed_groups') || '[]')))

const sourceLabelKeys: Record<string, string> = {
  telegram: 'Telegram',
  api_server: 'API Server',
  cli: 'CLI',
  discord: 'Discord',
  slack: 'Slack',
  matrix: 'Matrix',
  whatsapp: 'WhatsApp',
  signal: 'Signal',
  email: 'Email',
  sms: 'SMS',
  dingtalk: 'DingTalk',
  feishu: 'Feishu',
  wecom: 'WeCom',
  weixin: 'WeChat',
  bluebubbles: 'iMessage',
  mattermost: 'Mattermost',
  cron: 'Cron',
}

function getSourceLabel(source?: string): string {
  if (!source) return ''
  return sourceLabelKeys[source] || source
}

// Source sort order: api_server first, cron last, others alphabetical
function sourceSortKey(source: string): number {
  if (source === 'api_server') return -1
  if (source === 'cron') return 999
  return 0
}

// Group sessions by source, with sort order
interface SessionGroup {
  source: string
  label: string
  sessions: Session[]
}

interface AgentGroup {
  category: string
  agents: AgentInfo[]
}

function getAgentSeed(value: string): number {
  return [...value].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 17)
}

function getAgentInitial(value: string): string {
  const words = String(value || '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return 'A'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase()
}

function getAgentToneStyle(seedValue: string) {
  const hue = getAgentSeed(seedValue)
  return {
    '--agent-hue': `${hue}`,
  }
}

function getAgentModelLabel(agent?: Partial<AgentInfo> | null): string {
  const provider = String(agent?.provider || '').trim()
  const model = String(agent?.model || '').trim()
  if (provider && model) return `${provider} / ${model}`
  return model || provider || ''
}

function matchesAgentKeyword(agent: AgentInfo, keyword: string): boolean {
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
}

const groupedSessions = computed<SessionGroup[]>(() => {
  const all = [...chatStore.visibleSessions].sort((a, b) => b.createdAt - a.createdAt)

  const map = new Map<string, Session[]>()
  for (const s of all) {
    const key = s.source || ''
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(s)
  }

  const keys = [...map.keys()].sort((a, b) => {
    const ka = sourceSortKey(a)
    const kb = sourceSortKey(b)
    if (ka !== kb) return ka - kb
    return a.localeCompare(b)
  })

  return keys.map(key => ({
    source: key,
    label: key ? getSourceLabel(key) : t('chat.other'),
    sessions: map.get(key)!,
  }))
})

function toggleGroup(source: string) {
  const isExpanded = !collapsedGroups.value.has(source)
  if (isExpanded) {
    collapsedGroups.value = new Set([...collapsedGroups.value, source])
  } else {
    collapsedGroups.value = new Set(
      groupedSessions.value.map(g => g.source).filter(s => s !== source)
    )
  }
  localStorage.setItem('hermes_collapsed_groups', JSON.stringify([...collapsedGroups.value]))
}

// Ensure the active session's group is expanded
watch(groupedSessions, (groups) => {
  if (localStorage.getItem('hermes_collapsed_groups') !== null) {
    // Has saved state — still ensure active session's group is visible
    const activeSource = chatStore.activeSession?.source
    if (activeSource && collapsedGroups.value.has(activeSource)) {
      collapsedGroups.value = new Set([...collapsedGroups.value].filter(s => s !== activeSource))
      localStorage.setItem('hermes_collapsed_groups', JSON.stringify([...collapsedGroups.value]))
    }
    return
  }
  // No saved state: expand only the first group
  collapsedGroups.value = new Set(groups.slice(1).map(g => g.source))
  localStorage.setItem('hermes_collapsed_groups', JSON.stringify([...collapsedGroups.value]))
}, { once: true })

const activeSessionTitle = computed(() =>
  chatStore.activeSession?.title || t('chat.newChat'),
)
const routeAgentName = computed(() => chatStore.routeAgentBinding?.name || '')
const routeAgentId = computed(() => route.name === 'agent-chat' ? String(route.params.id || '') : '')
const activeRuntimeModelLabel = computed(() => {
  const provider = String(chatStore.activeSession?.provider || '').trim()
  const model = String(chatStore.activeSession?.model || '').trim()
  if (provider && model) return `${provider} / ${model}`
  return model || provider || ''
})
const routeAgentModelLabel = computed(() => {
  const binding = chatStore.routeAgentBinding
  if (!binding) return ''
  if (binding.provider && binding.model) return `${binding.provider} / ${binding.model}`
  return binding.model || binding.provider || ''
})

const groupedAgents = computed<AgentGroup[]>(() => {
  const sorted = [...agents.value].sort((a, b) => {
    const ca = String(a.category || t('agents.uncategorized'))
    const cb = String(b.category || t('agents.uncategorized'))
    if (ca !== cb) return ca.localeCompare(cb, 'zh-Hans-CN')
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })

  const map = new Map<string, AgentInfo[]>()
  for (const agent of sorted) {
    const category = String(agent.category || t('agents.uncategorized')).trim() || t('agents.uncategorized')
    if (!map.has(category)) map.set(category, [])
    map.get(category)!.push(agent)
  }

  return [...map.entries()].map(([category, agents]) => ({ category, agents }))
})

const filteredGroupedAgents = computed<AgentGroup[]>(() => {
  const keyword = agentSearch.value.trim().toLowerCase()
  if (!keyword) return groupedAgents.value

  return groupedAgents.value
    .map(group => ({
      ...group,
      agents: group.agents.filter(agent => matchesAgentKeyword(agent, keyword)),
    }))
    .filter(group => group.agents.length > 0)
})

const visibleAgentCount = computed(() =>
  filteredGroupedAgents.value.reduce((sum, group) => sum + group.agents.length, 0),
)

function persistCollapsedAgentGroups() {
  localStorage.setItem(AGENT_GROUPS_STORAGE_KEY, JSON.stringify([...collapsedAgentGroups.value]))
}

function isAgentGroupCollapsed(category: string): boolean {
  if (agentSearch.value.trim()) return false
  return collapsedAgentGroups.value.has(category)
}

function toggleAgentGroup(category: string) {
  const next = new Set(collapsedAgentGroups.value)
  if (next.has(category)) {
    next.delete(category)
  } else {
    next.add(category)
  }
  collapsedAgentGroups.value = next
  persistCollapsedAgentGroups()
}

watch(groupedAgents, (groups) => {
  const availableCategories = new Set(groups.map(group => group.category))
  const next = [...collapsedAgentGroups.value].filter(category => availableCategories.has(category))
  if (next.length !== collapsedAgentGroups.value.size) {
    collapsedAgentGroups.value = new Set(next)
    persistCollapsedAgentGroups()
  }
})

const activeDirectoryCard = computed(() => {
  const currentAgent = routeAgentId.value
    ? agents.value.find(agent => agent.id === routeAgentId.value) || null
    : null

  if (!currentAgent && !routeAgentId.value) {
    return {
      title: t('chat.generalChat'),
      subtitle: t('chat.generalChatHint'),
      description: t('chat.agentDirectoryHint'),
      category: '',
    }
  }

  return {
    title: routeAgentName.value || currentAgent?.name || t('chat.generalChat'),
    subtitle: routeAgentModelLabel.value || getAgentModelLabel(currentAgent),
    description: chatStore.routeAgentBinding?.description || currentAgent?.description || t('chat.agentDirectoryHint'),
    category: chatStore.routeAgentBinding?.category || currentAgent?.category || '',
  }
})

const MODEL_CONTEXT: Record<string, number> = {
  'claude-opus-4': 200000,
  'claude-sonnet-4': 200000,
  'claude-haiku-4': 200000,
  'claude-3.5-sonnet': 200000,
  'claude-3.5-haiku': 200000,
  'claude-3-opus': 200000,
  'claude-3-sonnet': 200000,
  'claude-3-haiku': 200000,
  'gpt-4o': 128000,
  'gpt-4o-mini': 128000,
  'gpt-4-turbo': 128000,
  'gpt-4': 8192,
  'gpt-3.5-turbo': 16385,
  'o1': 200000,
  'o1-mini': 128000,
  'o3': 200000,
  'o3-mini': 200000,
  'o4-mini': 200000,
  'deepseek-chat': 65536,
  'deepseek-reasoner': 65536,
  'gemini-2.5-pro': 1000000,
  'gemini-2.5-flash': 1000000,
  'gemini-2.0-flash': 1000000,
  'glm-4-plus': 128000,
  'glm-4': 128000,
  'qwen-max': 128000,
  'qwen-plus': 128000,
  'qwen-turbo': 128000,
}

function getContextWindowForModel(model?: string | null): number | null {
  const value = String(model || '')
  for (const [key, val] of Object.entries(MODEL_CONTEXT)) {
    if (value.includes(key)) return val
  }
  return null
}

function formatTokens(n: number): string {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(n)
}

function getSessionTotalTokens(session?: Session | null): number {
  if (!session) return 0
  return (session.inputTokens ?? 0) + (session.outputTokens ?? 0)
}

function getContextUsagePercent(session?: Session | null): number | null {
  const windowSize = getContextWindowForModel(session?.model)
  if (!windowSize || windowSize <= 0) return null
  return Math.min(100, (getSessionTotalTokens(session) / windowSize) * 100)
}

function formatContextUsage(session?: Session | null): string {
  const total = getSessionTotalTokens(session)
  const windowSize = getContextWindowForModel(session?.model)
  if (!windowSize) return t('chat.contextUnknown')
  return `${formatTokens(total)} / ${formatTokens(windowSize)}`
}

function formatContextPercent(session?: Session | null): string {
  const percent = getContextUsagePercent(session)
  if (percent === null) return '--'
  if (percent >= 10) return `${Math.round(percent)}%`
  return `${percent.toFixed(1)}%`
}

const activeSessionSource = computed(() =>
  chatStore.activeSession?.source || '',
)

const activeSessionContextUsage = computed(() => formatContextUsage(chatStore.activeSession))
const activeSessionContextPercent = computed(() => formatContextPercent(chatStore.activeSession))
const activeSessionContextProgress = computed(() => getContextUsagePercent(chatStore.activeSession) ?? 0)

function handleNewChat() {
  chatStore.newChat()
}

async function loadAgents() {
  agentsLoading.value = true
  agentsError.value = ''
  try {
    agents.value = await fetchAgents()
  } catch (err: any) {
    console.error('Failed to load agents for chat panel:', err)
    agentsError.value = err?.message === 'Unauthorized'
      ? '登录已失效，请重新登录后再选择 Agent。'
      : '加载 Agent 列表失败，请刷新页面重试。'
  } finally {
    agentsLoading.value = false
  }
}

async function openAgentChat(agent: AgentInfo) {
  if (route.name === 'agent-chat' && String(route.params.id || '') === agent.id) {
    if (mobileQuery?.matches) showSessions.value = false
    return
  }

  await router.push({ name: 'agent-chat', params: { id: agent.id } })
  if (mobileQuery?.matches) showSessions.value = false
}

async function openGeneralChat() {
  if (route.name === 'chat') {
    if (mobileQuery?.matches) showSessions.value = false
    return
  }

  await router.push({ name: 'chat' })
  if (mobileQuery?.matches) showSessions.value = false
}

function copySessionId(id?: string) {
  const sessionId = id || chatStore.activeSessionId
  if (sessionId) {
    navigator.clipboard.writeText(sessionId)
    message.success(t('common.copied'))
  }
}

function handleDeleteSession(id: string) {
  chatStore.deleteSession(id)
  message.success(t('chat.sessionDeleted'))
}

function formatTime(ts: number) {
  const d = new Date(ts)
  const now = new Date()
  const isToday = d.toDateString() === now.toDateString()
  if (isToday) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

// Context menu
const contextMenuOptions = computed(() => [
  { label: t('chat.rename'), key: 'rename' },
  { label: t('chat.copySessionId'), key: 'copy-id' },
])
const contextSessionId = ref<string | null>(null)

function handleContextMenu(e: MouseEvent, sessionId: string) {
  e.preventDefault()
  contextSessionId.value = sessionId
  showContextMenu.value = true
  contextMenuX.value = e.clientX
  contextMenuY.value = e.clientY
}

const showContextMenu = ref(false)
const contextMenuX = ref(0)
const contextMenuY = ref(0)

function handleContextMenuSelect(key: string) {
  showContextMenu.value = false
  if (!contextSessionId.value) return
  if (key === 'copy-id') {
    copySessionId(contextSessionId.value)
  } else if (key === 'rename') {
    const session = chatStore.sessions.find(s => s.id === contextSessionId.value)
    renameSessionId.value = contextSessionId.value
    renameValue.value = session?.title || ''
    showRenameModal.value = true
    nextTick(() => {
      renameInputRef.value?.focus()
    })
  }
}

function handleClickOutside() {
  showContextMenu.value = false
}

async function handleRenameConfirm() {
  if (!renameSessionId.value || !renameValue.value.trim()) return
  const ok = await renameSession(renameSessionId.value, renameValue.value.trim())
  if (ok) {
    const session = chatStore.sessions.find(s => s.id === renameSessionId.value)
    if (session) session.title = renameValue.value.trim()
    if (chatStore.activeSession?.id === renameSessionId.value) {
      chatStore.activeSession.title = renameValue.value.trim()
    }
    message.success(t('chat.renamed'))
  } else {
    message.error(t('chat.renameFailed'))
  }
  showRenameModal.value = false
}
</script>

<template>
  <div class="chat-panel">
    <!-- Session List -->
    <div class="session-backdrop" :class="{ active: showSessions }" @click="showSessions = false" />
    <aside class="session-list" :class="{ collapsed: !showSessions }">
      <div class="session-list-header">
        <span v-if="showSessions" class="session-list-title">{{ t('chat.sessions') }}</span>
        <div class="session-list-actions">
          <button class="session-close-btn" @click="showSessions = false">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
          <NButton quaternary size="tiny" @click="handleNewChat" circle>
          <template #icon>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </template>
        </NButton>
        </div>
      </div>
      <div v-if="showSessions" class="session-items">
        <div class="agent-directory">
          <div class="agent-directory-header">
            <span class="agent-directory-title">{{ t('chat.agentDirectory') }}</span>
            <div class="agent-directory-header-actions">
              <button class="agent-directory-toggle" @click="showAgentDirectory = !showAgentDirectory">
                {{ showAgentDirectory ? t('chat.hideAgents') : t('chat.showAgents') }}
              </button>
            </div>
          </div>
          <div class="agent-directory-tip">{{ t('chat.agentDirectoryHint') }}</div>
          <template v-if="showAgentDirectory">
          <div class="agent-directory-toolbar">
            <NInput
              v-model:value="agentSearch"
              clearable
              size="small"
              :placeholder="t('chat.agentSearchPlaceholder')"
            />
            <span class="agent-directory-count">
              {{ t('chat.agentCount', { visible: visibleAgentCount, total: agents.length }) }}
            </span>
          </div>
          <div class="agent-current-card">
            <div class="agent-current-kicker">{{ t('chat.currentAgent') }}</div>
            <div class="agent-current-main">
              <span class="agent-item-avatar agent-item-avatar-current" :style="getAgentToneStyle(activeDirectoryCard.title)">
                {{ getAgentInitial(activeDirectoryCard.title) }}
              </span>
              <div class="agent-current-content">
                <div class="agent-current-title-row">
                  <span class="agent-current-title">{{ activeDirectoryCard.title }}</span>
                  <span v-if="activeDirectoryCard.category" class="agent-current-category">{{ activeDirectoryCard.category }}</span>
                </div>
                <div v-if="activeDirectoryCard.subtitle" class="agent-current-subtitle">{{ activeDirectoryCard.subtitle }}</div>
              </div>
            </div>
            <div class="agent-current-description">{{ activeDirectoryCard.description }}</div>
          </div>
          <button
            class="agent-item agent-item-general"
            :class="{ active: !routeAgentId }"
            @click="openGeneralChat()"
          >
            <div class="agent-item-top">
              <span class="agent-item-avatar agent-item-avatar-general" :style="getAgentToneStyle('general-chat')">
                {{ getAgentInitial(t('chat.generalChat')) }}
              </span>
              <div class="agent-item-main">
                <div class="agent-item-row">
                  <span class="agent-item-name">{{ t('chat.generalChat') }}</span>
                </div>
                <span class="agent-item-description">{{ t('chat.generalChatHint') }}</span>
              </div>
            </div>
          </button>
          <div v-if="agentsLoading" class="session-loading">{{ t('common.loading') }}</div>
          <div v-else-if="agentsError" class="session-empty">{{ agentsError }}</div>
          <div v-else-if="visibleAgentCount === 0" class="session-empty">{{ t('chat.noAgentMatches') }}</div>
          <template v-else v-for="group in filteredGroupedAgents" :key="group.category">
            <div class="agent-group-block" :class="{ collapsed: isAgentGroupCollapsed(group.category) }">
              <button
                type="button"
                class="agent-group-heading"
                :aria-expanded="!isAgentGroupCollapsed(group.category)"
                :title="isAgentGroupCollapsed(group.category) ? t('chat.expandAgentGroup') : t('chat.collapseAgentGroup')"
                @click="toggleAgentGroup(group.category)"
              >
                <div class="agent-group-heading-main">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="agent-group-chevron" :class="{ collapsed: isAgentGroupCollapsed(group.category) }"><polyline points="9 18 15 12 9 6"/></svg>
                  <div class="agent-group-label">{{ group.category }}</div>
                </div>
                <div class="agent-group-count">{{ group.agents.length }}</div>
              </button>
              <div v-if="!isAgentGroupCollapsed(group.category)" class="agent-group-list">
                <button
                  v-for="agent in group.agents"
                  :key="agent.id"
                  class="agent-item"
                  :class="{ active: agent.id === routeAgentId }"
                  @click="openAgentChat(agent)"
                >
                  <div class="agent-item-top">
                    <span class="agent-item-avatar" :style="getAgentToneStyle(agent.id || agent.name)">
                      <span v-if="agent.emoji" class="agent-item-emoji">{{ agent.emoji }}</span>
                      <span v-else>{{ getAgentInitial(agent.name) }}</span>
                    </span>
                    <div class="agent-item-main">
                      <div class="agent-item-row">
                        <span class="agent-item-name">{{ agent.name }}</span>
                        <span v-if="agent.category" class="agent-item-category">{{ agent.category }}</span>
                      </div>
                      <span v-if="agent.description" class="agent-item-description">{{ agent.description }}</span>
                      <div class="agent-item-meta-row">
                        <span v-if="getAgentModelLabel(agent)" class="agent-item-model">{{ getAgentModelLabel(agent) }}</span>
                        <span v-if="agent.skills?.length" class="agent-item-skills">{{ agent.skills.slice(0, 2).join(' · ') }}</span>
                      </div>
                    </div>
                  </div>
                </button>
              </div>
            </div>
          </template>
          </template>
        </div>

        <div class="session-divider" />
        <div v-if="chatStore.isLoadingSessions && chatStore.visibleSessions.length === 0" class="session-loading">{{ t('common.loading') }}</div>
        <div v-else-if="chatStore.visibleSessions.length === 0" class="session-empty">{{ t('chat.noSessions') }}</div>
        <template v-for="group in groupedSessions" :key="group.source">
          <div class="session-group-header" @click="toggleGroup(group.source)">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="group-chevron" :class="{ collapsed: collapsedGroups.has(group.source) }"><polyline points="9 18 15 12 9 6"/></svg>
            <span class="session-group-label">{{ group.label }}</span>
            <span class="session-group-count">{{ group.sessions.length }}</span>
          </div>
          <template v-if="!collapsedGroups.has(group.source)">
            <button
              v-for="s in group.sessions"
              :key="s.id"
              class="session-item"
              :class="{ active: s.id === chatStore.activeSessionId }"
              @click="handleSessionClick(s)"
              @contextmenu="handleContextMenu($event, s.id)"
            >
              <div class="session-item-content">
                <span class="session-item-title">{{ s.title }}</span>
                <span class="session-item-meta">
                  <span v-if="s.model" class="session-item-model">{{ s.model }}</span>
                  <span class="session-item-context">{{ formatContextPercent(s) }}</span>
                  <span class="session-item-time">{{ formatTime(s.createdAt) }}</span>
                </span>
              </div>
              <NPopconfirm
                v-if="s.id !== chatStore.activeSessionId || chatStore.visibleSessions.length > 1"
                @positive-click="handleDeleteSession(s.id)"
              >
                <template #trigger>
                  <button class="session-item-delete" @click.stop>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  </button>
                </template>
                {{ t('chat.deleteSession') }}
              </NPopconfirm>
            </button>
          </template>
        </template>
      </div>
    </aside>

    <!-- Context Menu -->
    <NDropdown
      placement="bottom-start"
      trigger="manual"
      :x="contextMenuX"
      :y="contextMenuY"
      :options="contextMenuOptions"
      :show="showContextMenu"
      @select="handleContextMenuSelect"
      @clickoutside="handleClickOutside"
    />

    <!-- Rename Modal -->
    <NModal
      v-model:show="showRenameModal"
      preset="dialog"
      :title="t('chat.renameSession')"
      :positive-text="t('common.ok')"
      :negative-text="t('common.cancel')"
      @positive-click="handleRenameConfirm"
    >
      <NInput
        ref="renameInputRef"
        v-model:value="renameValue"
        :placeholder="t('chat.enterNewTitle')"
        @keydown.enter="handleRenameConfirm"
      />
    </NModal>

    <!-- Chat Area -->
    <div class="chat-main">
      <header class="chat-header">
        <div class="header-left">
          <NButton quaternary size="small" @click="showSessions = !showSessions" circle>
            <template #icon>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
            </template>
          </NButton>
          <span class="header-session-title">{{ activeSessionTitle }}</span>
          <span v-if="routeAgentName" class="agent-badge">{{ routeAgentName }}</span>
          <span v-if="activeRuntimeModelLabel" class="model-badge">{{ activeRuntimeModelLabel }}</span>
          <span v-else-if="routeAgentModelLabel" class="model-badge">{{ routeAgentModelLabel }}</span>
          <span v-if="activeSessionSource" class="source-badge">{{ getSourceLabel(activeSessionSource) }}</span>
          <span class="context-badge">{{ t('chat.contextUsed') }} {{ activeSessionContextPercent }}</span>
        </div>
        <div class="header-actions">
          <NTooltip trigger="hover">
            <template #trigger>
              <NButton quaternary size="small" @click="copySessionId()" circle>
                <template #icon>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                </template>
              </NButton>
            </template>
            {{ t('chat.copySessionId') }}
          </NTooltip>
          <NButton size="small" @click="handleNewChat">
            <template #icon>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            </template>
            {{ t('chat.newChat') }}
          </NButton>
        </div>
      </header>

      <MessageList />
      <div class="context-info-card">
        <div class="context-info-copy">
          <span class="context-info-label">{{ t('chat.contextUsed') }}</span>
          <span class="context-info-value">{{ activeSessionContextUsage }}</span>
          <span class="context-info-rate">{{ activeSessionContextPercent }}</span>
        </div>
        <div class="context-progress">
          <div class="context-progress-bar" :style="{ width: `${activeSessionContextProgress}%` }" />
        </div>
      </div>
      <ChatInput />
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.chat-panel {
  display: flex;
  height: 100%;
  position: relative;
}

.agent-directory {
  padding: 12px;
  margin-bottom: 12px;
  border: 1px solid rgba($accent-primary, 0.08);
  border-radius: 18px;
  background:
    linear-gradient(180deg, rgba($accent-primary, 0.08), rgba($accent-primary, 0.02) 42%, transparent 100%),
    rgba(255, 255, 255, 0.02);
}

.agent-directory-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.agent-directory-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.agent-directory-toggle {
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
  color: $text-secondary;
  font-size: 11px;
  cursor: pointer;
  padding: 4px 9px;
  border-radius: 999px;

  &:hover {
    background: rgba($accent-primary, 0.08);
    color: $text-primary;
  }
}

.agent-directory-tip {
  font-size: 12px;
  color: $text-muted;
  line-height: 1.55;
}

.agent-directory-title {
  font-size: 12px;
  font-weight: 700;
  color: $text-secondary;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.agent-directory-toolbar {
  display: grid;
  gap: 8px;
  margin: 12px 0 10px;
}

.agent-directory-count {
  font-size: 11px;
  color: $text-muted;
}

.agent-current-card {
  padding: 12px;
  border-radius: 16px;
  border: 1px solid rgba($accent-primary, 0.18);
  background:
    radial-gradient(circle at top right, rgba($accent-primary, 0.14), transparent 42%),
    rgba(255, 255, 255, 0.04);
  margin-bottom: 10px;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.02);
}

.agent-current-kicker {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: $text-muted;
  margin-bottom: 6px;
}

.agent-current-main,
.agent-item-top {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
}

.agent-current-content,
.agent-item-main {
  min-width: 0;
  flex: 1;
}

.agent-current-title-row,
.agent-item-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.agent-current-title {
  font-size: 14px;
  font-weight: 700;
  color: $text-primary;
}

.agent-item-avatar {
  width: 36px;
  height: 36px;
  border-radius: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 800;
  color: hsl(var(--agent-hue) 55% 96%);
  background:
    linear-gradient(145deg, hsl(var(--agent-hue) 65% 56%), hsl(calc(var(--agent-hue) + 22) 72% 44%));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    0 10px 18px rgba(0, 0, 0, 0.16);
}

.agent-item-avatar-current {
  width: 40px;
  height: 40px;
  border-radius: 14px;
}

.agent-item-avatar-general {
  background:
    linear-gradient(145deg, hsl(var(--agent-hue) 50% 60%), hsl(calc(var(--agent-hue) + 14) 42% 45%));
}

.agent-current-category,
.agent-item-category,
.agent-group-count {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba($accent-primary, 0.16);
  background: rgba($accent-primary, 0.1);
  color: $accent-primary;
  font-size: 10px;
  line-height: 1.4;
}

.agent-current-subtitle {
  font-size: 11px;
  color: $text-muted;
  margin-top: 4px;
}

.agent-current-description {
  font-size: 12px;
  line-height: 1.55;
  color: $text-secondary;
  margin-top: 6px;
}

.agent-group-block + .agent-group-block {
  margin-top: 12px;
}

.agent-group-block {
  padding: 10px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.06);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.03), rgba(255, 255, 255, 0.015));
}

.agent-group-block.collapsed {
  padding-bottom: 8px;
}

.agent-group-heading {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 2px 4px;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  text-align: left;
  border-radius: 12px;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.agent-group-heading:hover {
  background: rgba($accent-primary, 0.06);
}

.agent-group-heading-main {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.agent-group-chevron {
  flex-shrink: 0;
  color: $text-muted;
  transition: transform 0.15s ease, color 0.15s ease;
  transform: rotate(90deg);
}

.agent-group-heading:hover .agent-group-chevron {
  color: $text-primary;
}

.agent-group-chevron.collapsed {
  transform: rotate(0deg);
}

.agent-group-label {
  font-size: 11px;
  font-weight: 700;
  color: $text-muted;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.agent-group-list {
  display: grid;
  gap: 6px;
  margin-top: 6px;
}

.agent-item {
  width: 100%;
  position: relative;
  border: 1px solid rgba(255, 255, 255, 0.05);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.04), rgba(255, 255, 255, 0.02));
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 14px;
  cursor: pointer;
  color: inherit;
  transition: background-color 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
}

.agent-item:hover {
  background:
    linear-gradient(180deg, rgba($accent-primary, 0.12), rgba($accent-primary, 0.06));
  border-color: rgba($accent-primary, 0.16);
  transform: translateY(-1px);
  box-shadow: 0 10px 20px rgba(0, 0, 0, 0.14);
}

.agent-item.active {
  background:
    linear-gradient(180deg, rgba($accent-primary, 0.18), rgba($accent-primary, 0.09));
  border-color: rgba($accent-primary, 0.24);
  box-shadow:
    inset 0 0 0 1px rgba($accent-primary, 0.06),
    0 12px 22px rgba($accent-primary, 0.12);
}

.agent-item::before {
  content: '';
  position: absolute;
  left: 0;
  top: 10px;
  bottom: 10px;
  width: 3px;
  border-radius: 999px;
  background: transparent;
  transition: background-color 0.15s ease;
}

.agent-item.active::before,
.agent-item:hover::before {
  background: rgba($accent-primary, 0.9);
}

.agent-item-general {
  margin-bottom: 12px;
}

.agent-item-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: $text-primary;
  min-width: 0;
  text-align: left;
}

.agent-item-emoji {
  font-size: 15px;
  line-height: 1;
}

.agent-item-description {
  font-size: 11px;
  line-height: 1.55;
  color: $text-muted;
  text-align: left;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.agent-item-meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.agent-item-model {
  font-size: 10px;
  color: rgba($accent-primary, 0.95);
  background: rgba($accent-primary, 0.11);
  padding: 2px 7px;
  border-radius: 999px;
  text-align: left;
  line-height: 1.4;
}

.session-divider {
  height: 1px;
  margin: 2px 4px 10px;
  background: rgba(255, 255, 255, 0.06);
}

.agent-item-skills {
  font-size: 10px;
  color: $text-secondary;
  background: rgba(255, 255, 255, 0.08);
  padding: 2px 7px;
  border-radius: 999px;
  line-height: 1.4;
}

.session-list {
  width: 288px;
  border-right: 1px solid $border-color;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  transition: width $transition-normal, opacity $transition-normal;
  overflow: hidden;

  &.collapsed {
    width: 0;
    border-right: none;
    opacity: 0;
    pointer-events: none;
  }

  @media (max-width: $breakpoint-mobile) {
    position: absolute;
    left: 0;
    top: 0;
    height: 100%;
    z-index: 10;
    background: $bg-card;
    box-shadow: 2px 0 8px rgba(0, 0, 0, 0.1);
    width: min(88vw, 320px);

    &.collapsed {
      transform: translateX(-100%);
      opacity: 0;
    }
  }
}

@media (max-width: $breakpoint-mobile) {
  .session-close-btn {
    display: flex;
  }

  .session-backdrop {
    position: absolute;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    z-index: 9;
    opacity: 0;
    pointer-events: none;
    transition: opacity $transition-fast;

    &.active {
      opacity: 1;
      pointer-events: auto;
    }
  }
}

.session-list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px;
  flex-shrink: 0;
}

.session-list-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.session-close-btn {
  display: none;
  border: none;
  background: none;
  cursor: pointer;
  color: $text-secondary;
  padding: 4px;
  border-radius: $radius-sm;

  &:hover {
    background: rgba($accent-primary, 0.06);
  }
}

.session-list-title {
  font-size: 12px;
  font-weight: 600;
  color: $text-muted;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.session-group-header {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px 4px;
  cursor: pointer;
  user-select: none;
}

.group-chevron {
  flex-shrink: 0;
  transition: transform 0.15s ease;
  transform: rotate(90deg);

  &.collapsed {
    transform: rotate(0deg);
  }
}

.session-group-label {
  font-size: 10px;
  font-weight: 600;
  color: $text-muted;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.session-group-count {
  font-size: 10px;
  color: $text-muted;
  font-weight: 400;
}

.session-items {
  flex: 1;
  overflow-y: auto;
  padding: 8px 8px 12px;
}

.session-loading,
.session-empty {
  padding: 16px 10px;
  font-size: 12px;
  color: $text-muted;
  text-align: center;
}

.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 8px 10px;
  border: none;
  background: none;
  border-radius: $radius-sm;
  cursor: pointer;
  text-align: left;
  color: $text-secondary;
  transition: all $transition-fast;
  margin-bottom: 2px;

  &:hover {
    background: rgba($accent-primary, 0.06);
    color: $text-primary;

    .session-item-delete {
      opacity: 1;
    }
  }

  &.active {
    background: rgba($accent-primary, 0.1);
    color: $text-primary;
    font-weight: 500;
  }
}

.session-item-content {
  flex: 1;
  overflow: hidden;
}

.session-item-title {
  display: block;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-item-time {
  font-size: 11px;
  color: $text-muted;
}

.session-item-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}

.session-item-context {
  font-size: 10px;
  color: #8ed1a5;
  background: rgba(142, 209, 165, 0.12);
  padding: 0 5px;
  border-radius: 3px;
  line-height: 16px;
  flex-shrink: 0;
}

.session-item-model {
  font-size: 10px;
  color: $accent-primary;
  background: rgba($accent-primary, 0.08);
  padding: 0 5px;
  border-radius: 3px;
  line-height: 16px;
  flex-shrink: 0;
  max-width: 100px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-item-delete {
  flex-shrink: 0;
  opacity: 0.5;
  padding: 2px;
  border: none;
  background: none;
  color: $text-muted;
  cursor: pointer;
  border-radius: 3px;
  transition: all $transition-fast;

  &:hover {
    color: $error;
    background: rgba($error, 0.1);
  }
}

.chat-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-width: 0;
}

.chat-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 21px 20px;
  border-bottom: 1px solid $border-color;
  flex-shrink: 0;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
  flex: 1;
  min-width: 0;
}

.header-session-title {
  font-size: 16px;
  font-weight: 600;
  color: $text-primary;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.agent-badge {
  font-size: 11px;
  color: $accent-primary;
  background: rgba($accent-primary, 0.12);
  padding: 2px 8px;
  border-radius: 999px;
  flex-shrink: 0;
  white-space: nowrap;
  line-height: 16px;
}

.model-badge {
  font-size: 11px;
  color: var(--text-color-secondary);
  background: rgba(255, 255, 255, 0.06);
  padding: 2px 8px;
  border-radius: 999px;
  flex-shrink: 0;
  white-space: nowrap;
  line-height: 16px;
}

.source-badge {
  font-size: 10px;
  color: $text-muted;
  background: rgba($text-muted, 0.12);
  padding: 1px 7px;
  border-radius: 8px;
  flex-shrink: 0;
  white-space: nowrap;
  line-height: 16px;
}

.context-badge {
  font-size: 11px;
  color: #8ed1a5;
  background: rgba(142, 209, 165, 0.14);
  padding: 2px 8px;
  border-radius: 999px;
  flex-shrink: 0;
  white-space: nowrap;
  line-height: 16px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.context-info-card {
  padding: 10px 20px 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.03);
  flex-shrink: 0;
}

.context-info-copy {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: $text-muted;
  margin-bottom: 6px;
}

.context-info-label {
  color: $text-muted;
}

.context-info-value {
  color: $text-secondary;
}

.context-info-rate {
  color: #8ed1a5;
  font-weight: 700;
}

.context-progress {
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}

.context-progress-bar {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #6dbd88 0%, #e8b85d 72%, #df6d62 100%);
  transition: width 0.2s ease;
}

@media (max-width: $breakpoint-mobile) {
  .chat-header {
    padding: 16px 12px 16px 52px;
  }

  .context-info-card {
    padding: 10px 12px 8px;
  }
}
</style>

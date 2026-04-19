import { startRun, streamRunEvents, type ChatMessage, type RunEvent } from '@/api/chat'
import { deleteSession as deleteSessionApi, fetchSession, fetchSessions, type HermesMessage, type SessionSummary } from '@/api/sessions'
import type { AgentInfo } from '@/api/agents'
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { useAppStore } from './app'

export interface Attachment {
  id: string
  name: string
  type: string
  size: number
  url: string
  file?: File
}

export interface Message {
  id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  timestamp: number
  runtimeModel?: string
  runtimeProvider?: string
  toolName?: string
  toolPreview?: string
  toolArgs?: string
  toolResult?: string
  toolStatus?: 'running' | 'done' | 'error'
  isStreaming?: boolean
  attachments?: Attachment[]
}

export interface Session {
  id: string
  title: string
  source?: string
  messages: Message[]
  createdAt: number
  updatedAt: number
  model?: string
  provider?: string
  messageCount?: number
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  agentId?: string
  agentName?: string
}

export interface AgentBinding {
  id: string
  name: string
  category?: string
  description?: string
  system?: string
  workspace?: string
  model?: string
  provider?: string
  skills?: string[]
}

function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

async function uploadFiles(attachments: Attachment[]): Promise<{ name: string; path: string }[]> {
  if (attachments.length === 0) return []
  const formData = new FormData()
  for (const att of attachments) {
    if (att.file) formData.append('file', att.file, att.name)
  }
  const token = localStorage.getItem('hermes_api_key') || ''
  const res = await fetch('/upload', {
    method: 'POST',
    body: formData,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) throw new Error(`Upload failed: ${res.status}`)
  const data = await res.json() as { files: { name: string; path: string }[] }
  return data.files
}

function mapHermesMessages(msgs: HermesMessage[]): Message[] {
  // Build lookups from assistant messages with tool_calls
  const toolNameMap = new Map<string, string>()
  const toolArgsMap = new Map<string, string>()
  for (const msg of msgs) {
    if (msg.role === 'assistant' && msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        if (tc.id) {
          if (tc.function?.name) toolNameMap.set(tc.id, tc.function.name)
          if (tc.function?.arguments) toolArgsMap.set(tc.id, tc.function.arguments)
        }
      }
    }
  }

  const result: Message[] = []
  for (const msg of msgs) {
    // Skip assistant messages that only contain tool_calls (no meaningful content)
    if (msg.role === 'assistant' && msg.tool_calls?.length && !msg.content?.trim()) {
      // Emit a tool.started message for each tool call
      for (const tc of msg.tool_calls) {
        result.push({
          id: String(msg.id) + '_' + tc.id,
          role: 'tool',
          content: '',
          timestamp: Math.round(msg.timestamp * 1000),
          toolName: tc.function?.name || 'tool',
          toolArgs: tc.function?.arguments || undefined,
          toolStatus: 'done',
        })
      }
      continue
    }

    // Tool result messages
    if (msg.role === 'tool') {
      const tcId = msg.tool_call_id || ''
      const toolName = msg.tool_name || toolNameMap.get(tcId) || 'tool'
      const toolArgs = toolArgsMap.get(tcId) || undefined
      // Extract a short preview from the content
      let preview = ''
      if (msg.content) {
        try {
          const parsed = JSON.parse(msg.content)
          preview = parsed.url || parsed.title || parsed.preview || parsed.summary || ''
        } catch {
          preview = msg.content.slice(0, 80)
        }
      }
      // Find and remove the matching placeholder from tool_calls above
      const placeholderIdx = result.findIndex(
        m => m.role === 'tool' && m.toolName === toolName && !m.toolResult && m.id.includes('_' + tcId)
      )
      if (placeholderIdx !== -1) {
        result.splice(placeholderIdx, 1)
      }
      result.push({
        id: String(msg.id),
        role: 'tool',
        content: '',
        timestamp: Math.round(msg.timestamp * 1000),
        toolName,
        toolArgs,
        toolPreview: typeof preview === 'string' ? preview.slice(0, 100) || undefined : undefined,
        toolResult: msg.content || undefined,
        toolStatus: 'done',
      })
      continue
    }

    // Normal user/assistant messages
    result.push({
      id: String(msg.id),
      role: msg.role,
      content: msg.content || '',
      timestamp: Math.round(msg.timestamp * 1000),
    })
  }
  return result
}

function mapHermesSession(s: SessionSummary): Session {
  return {
    id: s.id,
    title: s.title || '',
    source: s.source || undefined,
    messages: [],
    createdAt: Math.round(s.started_at * 1000),
    updatedAt: Math.round((s.ended_at || s.started_at) * 1000),
    model: s.model,
    provider: (s as any).billing_provider || '',
    messageCount: s.message_count,
    inputTokens: s.input_tokens,
    outputTokens: s.output_tokens,
    reasoningTokens: s.reasoning_tokens,
    cacheReadTokens: s.cache_read_tokens,
    cacheWriteTokens: s.cache_write_tokens,
    agentId: undefined,
    agentName: undefined,
  }
}

export const useChatStore = defineStore('chat', () => {
  const STORAGE_KEY = 'hermes_active_session'
  const BINDINGS_KEY = 'hermes_session_agent_bindings'
  const sessions = ref<Session[]>([])
  const activeSessionId = ref<string | null>(localStorage.getItem(STORAGE_KEY))
  const sessionBindings = ref<Record<string, AgentBinding>>(JSON.parse(localStorage.getItem(BINDINGS_KEY) || '{}'))
  const routeAgentBinding = ref<AgentBinding | null>(null)
  const streamStates = ref<Map<string, AbortController>>(new Map())
  const isStreaming = computed(() => activeSessionId.value != null && streamStates.value.has(activeSessionId.value))
  const isLoadingSessions = ref(false)
  const isLoadingMessages = ref(false)

  const activeSession = ref<Session | null>(null)
  const messages = computed<Message[]>(() => activeSession.value?.messages || [])
  const visibleSessions = computed(() => {
    if (!routeAgentBinding.value) return sessions.value
    return sessions.value.filter(session => sessionBindings.value[session.id]?.id === routeAgentBinding.value?.id)
  })

  function persistBindings() {
    localStorage.setItem(BINDINGS_KEY, JSON.stringify(sessionBindings.value))
  }

  function toAgentBinding(agent: AgentInfo): AgentBinding {
    return {
      id: agent.id,
      name: agent.name,
      category: agent.category,
      description: agent.description,
      system: agent.system,
      workspace: agent.workspace,
      model: agent.model,
      provider: agent.provider,
      skills: agent.skills || [],
    }
  }

  function refreshSessionsForAgent(binding: AgentBinding) {
    let changed = false
    sessions.value.forEach(session => {
      const existing = sessionBindings.value[session.id]
      if (existing?.id !== binding.id) return

      sessionBindings.value[session.id] = binding
      session.agentId = binding.id
      session.agentName = binding.name

      if (activeSession.value?.id === session.id) {
        activeSession.value.agentId = binding.id
        activeSession.value.agentName = binding.name
      }

      changed = true
    })

    if (changed) {
      persistBindings()
    }
  }

  function buildAgentInstructions(binding: AgentBinding): string {
    const parts = [
      `You are the Hermes agent "${binding.name}".`,
      binding.description ? `Agent description: ${binding.description}` : '',
      binding.workspace ? `Working directory: ${binding.workspace}` : '',
      binding.skills?.length ? `Preferred skills: ${binding.skills.join(', ')}` : '',
      binding.system ? `Agent system prompt:\n${binding.system}` : '',
    ].filter(Boolean)
    return parts.join('\n\n')
  }

  async function loadSessions() {
    isLoadingSessions.value = true
    try {
      const list = await fetchSessions()
      sessions.value = list.map(mapHermesSession)
      sessions.value.forEach(session => {
        const binding = sessionBindings.value[session.id]
        if (binding) {
          session.agentId = binding.id
          session.agentName = binding.name
        }
      })
      // Restore last active session, fallback to most recent
      const savedId = activeSessionId.value
      const targetId = savedId && sessions.value.some(s => s.id === savedId)
        ? savedId
        : sessions.value[0]?.id
      if (targetId) {
        await switchSession(targetId)
      }
    } catch (err) {
      console.error('Failed to load sessions:', err)
    } finally {
      isLoadingSessions.value = false
    }
  }


  function createSession(): Session {
    const session: Session = {
      id: uid(),
      title: routeAgentBinding.value?.name || '',
      source: 'api_server',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      model: undefined,
      provider: undefined,
      agentId: routeAgentBinding.value?.id,
      agentName: routeAgentBinding.value?.name,
    }
    sessions.value.unshift(session)
    if (routeAgentBinding.value) {
      sessionBindings.value[session.id] = routeAgentBinding.value
      persistBindings()
    }
    return session
  }

  async function switchSession(sessionId: string) {
    activeSessionId.value = sessionId
    localStorage.setItem(STORAGE_KEY, sessionId)
    activeSession.value = sessions.value.find(s => s.id === sessionId) || null
    const storedBinding = sessionBindings.value[sessionId]
    const binding = routeAgentBinding.value && storedBinding?.id === routeAgentBinding.value.id
      ? routeAgentBinding.value
      : storedBinding
    if (activeSession.value && binding) {
      sessionBindings.value[sessionId] = binding
      persistBindings()
      activeSession.value.agentId = binding.id
      activeSession.value.agentName = binding.name
    }

    // If session has no messages loaded, fetch from API
    if (activeSession.value && activeSession.value.messages.length === 0) {
      isLoadingMessages.value = true
      try {
        const detail = await fetchSession(sessionId)
        if (detail && detail.messages) {
          const mapped = mapHermesMessages(detail.messages)
          activeSession.value.messages = mapped
          activeSession.value.inputTokens = detail.input_tokens
          activeSession.value.outputTokens = detail.output_tokens
          activeSession.value.reasoningTokens = detail.reasoning_tokens
          activeSession.value.cacheReadTokens = detail.cache_read_tokens
          activeSession.value.cacheWriteTokens = detail.cache_write_tokens
          // Update title: use Hermes title, or fallback to first user message
          if (detail.title) {
            activeSession.value.title = detail.title
          } else {
            const firstUser = mapped.find(m => m.role === 'user')
            if (firstUser) {
              const t = firstUser.content.slice(0, 40)
              activeSession.value.title = t + (firstUser.content.length > 40 ? '...' : '')
            }
          }
        }
      } catch (err) {
        console.error('Failed to load session messages:', err)
      } finally {
        isLoadingMessages.value = false
      }
    }
  }

  async function refreshSessionMetrics(sessionId: string) {
    try {
      const detail = await fetchSession(sessionId)
      if (!detail) return

      const target = sessions.value.find(s => s.id === sessionId)
      if (!target) return

      target.inputTokens = detail.input_tokens
      target.outputTokens = detail.output_tokens
      target.reasoningTokens = detail.reasoning_tokens
      target.cacheReadTokens = detail.cache_read_tokens
      target.cacheWriteTokens = detail.cache_write_tokens
      target.messageCount = detail.message_count
      target.updatedAt = Math.round((detail.ended_at || detail.started_at) * 1000)
      if (detail.model) target.model = detail.model
      if (detail.billing_provider) target.provider = detail.billing_provider

      if (activeSession.value?.id === sessionId) {
        activeSession.value.inputTokens = detail.input_tokens
        activeSession.value.outputTokens = detail.output_tokens
        activeSession.value.reasoningTokens = detail.reasoning_tokens
        activeSession.value.cacheReadTokens = detail.cache_read_tokens
        activeSession.value.cacheWriteTokens = detail.cache_write_tokens
        activeSession.value.messageCount = detail.message_count
        activeSession.value.updatedAt = Math.round((detail.ended_at || detail.started_at) * 1000)
        if (detail.model) activeSession.value.model = detail.model
        if (detail.billing_provider) activeSession.value.provider = detail.billing_provider
      }
    } catch (err) {
      console.error('Failed to refresh session metrics:', err)
    }
  }

  function newChat() {
    if (isStreaming.value) return
    const session = createSession()
    switchSession(session.id)
  }

  async function switchSessionModel(modelId: string, provider?: string) {
    if (!activeSession.value) return
    activeSession.value.model = modelId
    activeSession.value.provider = provider || ''
    // If provider changed, update global config too (Hermes requires it)
    if (provider) {
      const { useAppStore } = await import('./app')
      await useAppStore().switchModel(modelId, provider)
    }
  }

  async function deleteSession(sessionId: string) {
    await deleteSessionApi(sessionId)
    sessions.value = sessions.value.filter(s => s.id !== sessionId)
    if (sessionBindings.value[sessionId]) {
      delete sessionBindings.value[sessionId]
      persistBindings()
    }
    if (activeSessionId.value === sessionId) {
      const nextSessions = routeAgentBinding.value
        ? sessions.value.filter(session => sessionBindings.value[session.id]?.id === routeAgentBinding.value?.id)
        : sessions.value
      if (nextSessions.length > 0) {
        await switchSession(nextSessions[0].id)
      } else {
        const session = createSession()
        switchSession(session.id)
      }
    }
  }

  function getSessionMsgs(sessionId: string): Message[] {
    const s = sessions.value.find(s => s.id === sessionId)
    return s?.messages || []
  }

  function addMessage(sessionId: string, msg: Message) {
    const s = sessions.value.find(s => s.id === sessionId)
    if (s) s.messages.push(msg)
  }

  function updateMessage(sessionId: string, id: string, update: Partial<Message>) {
    const s = sessions.value.find(s => s.id === sessionId)
    if (!s) return
    const idx = s.messages.findIndex(m => m.id === id)
    if (idx !== -1) {
      s.messages[idx] = { ...s.messages[idx], ...update }
    }
  }

  function applyRuntimeToMessages(sessionId: string, messageIds: string[], runtime: { model?: string; provider?: string }) {
    if ((!runtime.model && !runtime.provider) || messageIds.length === 0) return
    const target = sessions.value.find(s => s.id === sessionId)
    if (!target) return

    const idSet = new Set(messageIds)
    target.messages = target.messages.map(message => {
      if (!idSet.has(message.id) || message.role !== 'assistant') return message
      return {
        ...message,
        runtimeModel: runtime.model || message.runtimeModel,
        runtimeProvider: runtime.provider || message.runtimeProvider,
      }
    })

    if (activeSession.value?.id === sessionId) {
      activeSession.value = {
        ...activeSession.value,
        messages: target.messages,
      }
    }
  }

  function updateSessionTitle(sessionId: string) {
    const target = sessions.value.find(s => s.id === sessionId)
    if (!target) return
    if (!target.title) {
      const firstUser = target.messages.find(m => m.role === 'user')
      if (firstUser) {
        const title = firstUser.attachments?.length
          ? firstUser.attachments.map(a => a.name).join(', ')
          : firstUser.content
        target.title = title.slice(0, 40) + (title.length > 40 ? '...' : '')
      }
    }
    target.updatedAt = Date.now()
  }

  async function sendMessage(content: string, attachments?: Attachment[]) {
    if ((!content.trim() && !(attachments && attachments.length > 0)) || isStreaming.value) return

    if (!activeSession.value) {
      const session = createSession()
      switchSession(session.id)
    }

    // Capture session ID at send time — all callbacks use this, not activeSessionId
    const sid = activeSessionId.value!

    const userMsg: Message = {
      id: uid(),
      role: 'user',
      content: content.trim(),
      timestamp: Date.now(),
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
    }
    addMessage(sid, userMsg)
    updateSessionTitle(sid)

    try {
      // Build conversation history from past messages
      const sessionMsgs = getSessionMsgs(sid)
      const history: ChatMessage[] = sessionMsgs
        .filter(m => (m.role === 'user' || m.role === 'assistant') && m.content.trim())
        .map(m => ({ role: m.role as 'user' | 'assistant' | 'system', content: m.content }))

      // Upload attachments and build input with file paths
      let inputText = content.trim()
      if (attachments && attachments.length > 0) {
        const uploaded = await uploadFiles(attachments)
        const pathParts = uploaded.map(f => `[File: ${f.name}](${f.path})`)
        inputText = inputText ? inputText + '\n\n' + pathParts.join('\n') : pathParts.join('\n')
      }

      const appStore = useAppStore()
      const storedBinding = sessionBindings.value[sid]
      const binding = routeAgentBinding.value && storedBinding?.id === routeAgentBinding.value.id
        ? routeAgentBinding.value
        : storedBinding
      if (binding) {
        sessionBindings.value[sid] = binding
        persistBindings()
      }
      const sessionModel = binding?.model || activeSession.value?.model || appStore.selectedModel
      if (binding?.provider && binding?.model) {
        await appStore.switchModel(binding.model, binding.provider)
      }
      const run = await startRun({
        input: inputText,
        conversation_history: history,
        session_id: sid,
        instructions: binding ? buildAgentInstructions(binding) : undefined,
        model: sessionModel || undefined,
      })

      const runId = (run as any).run_id || (run as any).id
      if (!runId) {
        addMessage(sid, {
          id: uid(),
          role: 'system',
          content: `Error: startRun returned no run ID. Response: ${JSON.stringify(run)}`,
          timestamp: Date.now(),
        })
        return
      }

      // Helper to clean up this session's stream state
      const cleanup = () => {
        streamStates.value.delete(sid)
      }

      const runAssistantMessageIds = new Set<string>()
      let runFinalized = false

      const finalizeRun = async () => {
        if (runFinalized) return
        runFinalized = true

        const msgs = getSessionMsgs(sid)
        const lastMsg = msgs[msgs.length - 1]
        if (lastMsg?.isStreaming) {
          updateMessage(sid, lastMsg.id, { isStreaming: false })
        }
        cleanup()
        updateSessionTitle(sid)
        await refreshSessionMetrics(sid)

        const target = sessions.value.find(session => session.id === sid)
        applyRuntimeToMessages(sid, [...runAssistantMessageIds], {
          model: target?.model,
          provider: target?.provider,
        })
      }

      // Listen to SSE events — all closures capture `sid`
      const ctrl = streamRunEvents(
        runId,
        // onEvent
        (evt: RunEvent) => {
          switch (evt.event) {
            case 'run.started':
              break

            case 'message.delta': {
              const msgs = getSessionMsgs(sid)
              const last = msgs[msgs.length - 1]
              if (last?.role === 'assistant' && last.isStreaming) {
                last.content += evt.delta || ''
              } else {
                const messageId = uid()
                addMessage(sid, {
                  id: messageId,
                  role: 'assistant',
                  content: evt.delta || '',
                  timestamp: Date.now(),
                  isStreaming: true,
                })
                runAssistantMessageIds.add(messageId)
              }
              break
            }

            case 'tool.started': {
              const msgs = getSessionMsgs(sid)
              const last = msgs[msgs.length - 1]
              if (last?.isStreaming) {
                updateMessage(sid, last.id, { isStreaming: false })
              }
              addMessage(sid, {
                id: uid(),
                role: 'tool',
                content: '',
                timestamp: Date.now(),
                toolName: evt.tool || evt.name,
                toolPreview: evt.preview,
                toolStatus: 'running',
              })
              break
            }

            case 'tool.completed': {
              const msgs = getSessionMsgs(sid)
              const toolMsgs = msgs.filter(
                m => m.role === 'tool' && m.toolStatus === 'running',
              )
              if (toolMsgs.length > 0) {
                const last = toolMsgs[toolMsgs.length - 1]
                updateMessage(sid, last.id, { toolStatus: 'done' })
              }
              break
            }

            case 'run.completed': {
              void finalizeRun()
              break
            }

            case 'run.failed': {
              const msgs = getSessionMsgs(sid)
              const lastErr = msgs[msgs.length - 1]
              if (lastErr?.isStreaming) {
                updateMessage(sid, lastErr.id, {
                  isStreaming: false,
                  content: evt.error ? `Error: ${evt.error}` : 'Run failed',
                  role: 'system',
                })
              } else {
                addMessage(sid, {
                  id: uid(),
                  role: 'system',
                  content: evt.error ? `Error: ${evt.error}` : 'Run failed',
                  timestamp: Date.now(),
                })
              }
              msgs.forEach((m, i) => {
                if (m.role === 'tool' && m.toolStatus === 'running') {
                  msgs[i] = { ...m, toolStatus: 'error' }
                }
              })
              cleanup()
              break
            }
          }
        },
        // onDone
        () => { void finalizeRun() },
        // onError
        (err) => {
          const msgs = getSessionMsgs(sid)
          const last = msgs[msgs.length - 1]
          if (last?.isStreaming) {
            updateMessage(sid, last.id, {
              isStreaming: false,
              content: `Error: ${err.message}`,
              role: 'system',
            })
          } else {
            addMessage(sid, {
              id: uid(),
              role: 'system',
              content: `Error: ${err.message}`,
              timestamp: Date.now(),
            })
          }
          cleanup()
        },
      )

      streamStates.value.set(sid, ctrl)
    } catch (err: any) {
      addMessage(sid, {
        id: uid(),
        role: 'system',
        content: `Error: ${err.message}`,
        timestamp: Date.now(),
      })
    }
  }

  function stopStreaming() {
    const sid = activeSessionId.value
    if (!sid) return
    const ctrl = streamStates.value.get(sid)
    if (ctrl) {
      ctrl.abort()
      const msgs = getSessionMsgs(sid)
      const lastMsg = msgs[msgs.length - 1]
      if (lastMsg?.isStreaming) {
        updateMessage(sid, lastMsg.id, { isStreaming: false })
      }
      streamStates.value.delete(sid)
    }
  }

  async function bindRouteAgent(agent: AgentInfo) {
    routeAgentBinding.value = toAgentBinding(agent)
    refreshSessionsForAgent(routeAgentBinding.value)

    sessions.value.forEach(session => {
      const binding = sessionBindings.value[session.id]
      if (binding?.id === routeAgentBinding.value?.id) {
        session.agentId = binding.id
        session.agentName = binding.name
      }
    })

    const matchingSessions = sessions.value.filter(session => sessionBindings.value[session.id]?.id === routeAgentBinding.value?.id)
    if (matchingSessions.length === 0 && !isStreaming.value) {
      const session = createSession()
      await switchSession(session.id)
      return
    }

    const currentVisible = activeSessionId.value && matchingSessions.some(session => session.id === activeSessionId.value)
    if (!currentVisible && matchingSessions.length > 0) {
      await switchSession(matchingSessions[0].id)
    }
  }

  function clearRouteAgent() {
    routeAgentBinding.value = null
  }

  return {
    sessions,
    activeSessionId,
    activeSession,
    messages,
    visibleSessions,
    routeAgentBinding,
    isStreaming,
    isLoadingSessions,
    isLoadingMessages,
    newChat,
    switchSession,
    switchSessionModel,
    deleteSession,
    sendMessage,
    stopStreaming,
    loadSessions,
    bindRouteAgent,
    clearRouteAgent,
    refreshSessionMetrics,
  }
})

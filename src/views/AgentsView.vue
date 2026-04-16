<script setup lang="ts">
import { ref, onMounted, h } from 'vue'
import { NButton, NDataTable, NTag, NSpace, NModal, NForm, NFormItem, NInput, NSwitch, NPopconfirm, NSpin, NEmpty, NDrawer, NDrawerContent, NDescriptions, NDescriptionsItem, NText, NScrollbar } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { fetchAgents, createAgent, updateAgent, deleteAgent, startAgent, stopAgent, restartAgent, getAgentLogs, type AgentInfo, type CreateAgentRequest } from '@/api/agents'

const { t } = useI18n()
const loading = ref(false)
const agents = ref<AgentInfo[]>([])
const showModal = ref(false)
const editingAgent = ref<AgentInfo | null>(null)
const skillsInput = ref('')
const formData = ref<CreateAgentRequest>({
  name: '',
  description: '',
  model: '',
  provider: '',
  skills: [],
  enabled: true,
  config: {},
})

// Detail drawer
const showDetailDrawer = ref(false)
const selectedAgent = ref<AgentInfo | null>(null)
const agentLogs = ref('')
const logsLoading = ref(false)
const logsTruncated = ref(false)
const logsTotalLines = ref(0)

const statusOptions = [
  { label: 'Running', value: 'running', type: 'success' },
  { label: 'Stopped', value: 'stopped', type: 'default' },
  { label: 'Starting', value: 'starting', type: 'warning' },
  { label: 'Stopping', value: 'stopping', type: 'warning' },
]

const columns = [
  {
    title: 'Name',
    key: 'name',
    width: 150,
  },
  {
    title: 'Description',
    key: 'description',
    ellipsis: true,
  },
  {
    title: 'Model',
    key: 'model',
    width: 120,
  },
  {
    title: 'Status',
    key: 'status',
    width: 100,
    render(row: AgentInfo) {
      const option = statusOptions.find(o => o.value === row.status)
      return h(NTag, { type: option?.type as any, size: 'small' }, { default: () => option?.label || row.status })
    },
  },
  {
    title: 'Enabled',
    key: 'enabled',
    width: 80,
    render(row: AgentInfo) {
      return h(NSwitch, {
        value: row.enabled,
        disabled: true,
        size: 'small',
      })
    },
  },
  {
    title: 'Skills',
    key: 'skills',
    width: 150,
    ellipsis: true,
    render(row: AgentInfo) {
      return row.skills?.slice(0, 3).join(', ') + (row.skills?.length > 3 ? '...' : '') || '-'
    },
  },
  {
    title: 'Actions',
    key: 'actions',
    width: 260,
    render(row: AgentInfo) {
      const isRunning = row.status === 'running'
      return h(NSpace, { size: 'small' }, {
        default: () => [
          h(NButton, {
            size: 'small',
            onClick: () => handleViewDetail(row),
          }, { default: () => 'Details' }),
          h(NButton, {
            size: 'small',
            onClick: () => handleEdit(row),
          }, { default: () => t('common.edit') }),
          isRunning
            ? h(NButton, { size: 'small', onClick: () => handleStop(row.id) }, { default: () => 'Stop' })
            : h(NButton, { size: 'small', type: 'primary', onClick: () => handleStart(row.id) }, { default: () => 'Start' }),
          h(NButton, {
            size: 'small',
            onClick: () => handleRestart(row.id),
            disabled: !isRunning,
          }, { default: () => 'Restart' }),
          h(NPopconfirm, {
            onPositiveClick: () => handleDelete(row.id),
          }, {
            trigger: () => h(NButton, { size: 'small', type: 'error' }, { default: () => t('common.delete') }),
            default: () => t('jobs.deleteConfirm') || 'Confirm delete?',
          }),
        ],
      })
    },
  },
]

onMounted(() => {
  loadAgents()
})

async function loadAgents() {
  loading.value = true
  try {
    agents.value = await fetchAgents()
  } catch (err: any) {
    console.error('Failed to load agents:', err)
  } finally {
    loading.value = false
  }
}

function handleCreate() {
  editingAgent.value = null
  skillsInput.value = ''
  formData.value = {
    name: '',
    description: '',
    model: '',
    provider: '',
    skills: [],
    enabled: true,
    config: {},
  }
  showModal.value = true
}

function handleEdit(agent: AgentInfo) {
  editingAgent.value = agent
  skillsInput.value = (agent.skills || []).join(', ')
  formData.value = {
    name: agent.name,
    description: agent.description || '',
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
  try {
    const data = {
      ...formData.value,
      skills: skillsInput.value.split(',').map(s => s.trim()).filter(s => s),
    }
    if (editingAgent.value) {
      await updateAgent(editingAgent.value.id, data)
    } else {
      await createAgent(data)
    }
    await loadAgents()
    handleModalClose()
  } catch (err: any) {
    console.error('Failed to save agent:', err)
  }
}

async function handleDelete(id: string) {
  try {
    await deleteAgent(id)
    await loadAgents()
  } catch (err: any) {
    console.error('Failed to delete agent:', err)
  }
}

async function handleStart(id: string) {
  try {
    await startAgent(id)
    await loadAgents()
  } catch (err: any) {
    console.error('Failed to start agent:', err)
  }
}

async function handleStop(id: string) {
  try {
    await stopAgent(id)
    await loadAgents()
  } catch (err: any) {
    console.error('Failed to stop agent:', err)
  }
}

async function handleRestart(id: string) {
  try {
    await restartAgent(id)
    await loadAgents()
  } catch (err: any) {
    console.error('Failed to restart agent:', err)
  }
}

async function handleViewDetail(agent: AgentInfo) {
  selectedAgent.value = agent
  showDetailDrawer.value = true
  await loadAgentLogs(agent.id)
}

async function loadAgentLogs(agentId: string) {
  logsLoading.value = true
  try {
    const result = await getAgentLogs(agentId, 200)
    agentLogs.value = result.logs
    logsTruncated.value = result.truncated
    logsTotalLines.value = result.total_lines
  } catch (err: any) {
    console.error('Failed to load agent logs:', err)
    agentLogs.value = 'Failed to load logs'
  } finally {
    logsLoading.value = false
  }
}

function formatTimestamp(ts: number | undefined): string {
  if (!ts) return '-'
  return new Date(ts * 1000).toLocaleString()
}
</script>

<template>
  <div class="agents-view">
    <header class="page-header">
      <h2 class="header-title">{{ t('agents.title') }}</h2>
      <NButton type="primary" size="small" @click="handleCreate">
        <template #icon>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
          </svg>
        </template>
        {{ t('agents.createAgent') }}
      </NButton>
    </header>

    <div class="agents-content">
      <NSpin :show="loading && agents.length === 0">
        <div v-if="agents.length === 0 && !loading" class="empty-state">
          <NEmpty :description="t('agents.noAgents')">
            <template #extra>
              <NButton size="small" type="primary" @click="handleCreate">
                {{ t('agents.createFirst') }}
              </NButton>
            </template>
          </NEmpty>
        </div>
        <NDataTable
          v-else
          :columns="columns"
          :data="agents"
          :bordered="false"
          :single-line="false"
          size="small"
          :row-props="(row: AgentInfo) => ({ style: 'cursor: pointer', onClick: () => handleViewDetail(row) })"
        />
      </NSpin>
    </div>

    <NModal
      v-model:show="showModal"
      preset="card"
      :title="editingAgent ? t('agents.editAgent') : t('agents.createAgent')"
      style="width: 500px; max-width: 90vw;"
    >
      <NForm :model="formData" label-placement="top">
        <NFormItem :label="t('agents.name')" required>
          <NInput v-model:value="formData.name" :placeholder="t('agents.namePlaceholder')" />
        </NFormItem>
        <NFormItem :label="t('agents.description')">
          <NInput v-model:value="formData.description" :placeholder="t('agents.descriptionPlaceholder')" type="textarea" :rows="2" />
        </NFormItem>
        <NFormItem :label="t('agents.model')">
          <NInput v-model:value="formData.model" :placeholder="t('agents.modelPlaceholder')" />
        </NFormItem>
        <NFormItem :label="t('agents.provider')">
          <NInput v-model:value="formData.provider" :placeholder="t('agents.providerPlaceholder')" />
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
          <NButton type="primary" @click="handleModalSave">{{ t('common.save') }}</NButton>
        </NSpace>
      </template>
    </NModal>

    <NDrawer v-model:show="showDetailDrawer" :width="600" placement="right">
      <NDrawerContent :title="selectedAgent?.name || 'Agent Details'" closable>
        <template #header>
          <NSpace vertical size="small" style="width: 100%;">
            <div style="font-size: 18px; font-weight: 600;">{{ selectedAgent?.name }}</div>
            <NTag v-if="selectedAgent" :type="selectedAgent.status === 'running' ? 'success' : 'default'" size="small">
              {{ selectedAgent.status }}
            </NTag>
          </NSpace>
        </template>

        <div v-if="selectedAgent" class="detail-content">
          <h4>Configuration</h4>
          <NDescriptions label-placement="top" size="small">
            <NDescriptionsItem label="ID">
              <NText code>{{ selectedAgent.id }}</NText>
            </NDescriptionsItem>
            <NDescriptionsItem label="Name">{{ selectedAgent.name }}</NDescriptionsItem>
            <NDescriptionsItem label="Description">{{ selectedAgent.description || '-' }}</NDescriptionsItem>
            <NDescriptionsItem label="Model">{{ selectedAgent.model || '-' }}</NDescriptionsItem>
            <NDescriptionsItem label="Provider">{{ selectedAgent.provider || '-' }}</NDescriptionsItem>
            <NDescriptionsItem label="Enabled">
              <NSwitch :value="selectedAgent.enabled" disabled size="small" />
            </NDescriptionsItem>
            <NDescriptionsItem label="Skills">
              <NSpace v-if="selectedAgent.skills?.length" size="small">
                <NTag v-for="skill in selectedAgent.skills" :key="skill" size="small">{{ skill }}</NTag>
              </NSpace>
              <span v-else>-</span>
            </NDescriptionsItem>
            <NDescriptionsItem label="Created">{{ formatTimestamp(selectedAgent.created_at) }}</NDescriptionsItem>
            <NDescriptionsItem label="Updated">{{ formatTimestamp(selectedAgent.updated_at) }}</NDescriptionsItem>
          </NDescriptions>

          <h4>Actions</h4>
          <NSpace>
            <NButton
              v-if="selectedAgent.status !== 'running'"
              type="primary"
              size="small"
              @click="handleStart(selectedAgent.id)"
            >
              Start
            </NButton>
            <NButton
              v-else
              size="small"
              @click="handleStop(selectedAgent.id)"
            >
              Stop
            </NButton>
            <NButton
              size="small"
              @click="handleRestart(selectedAgent.id)"
              :disabled="selectedAgent.status !== 'running'"
            >
              Restart
            </NButton>
            <NButton size="small" type="warning" @click="handleEdit(selectedAgent)">
              Edit
            </NButton>
          </NSpace>

          <h4>Logs
            <NButton size="tiny" @click="loadAgentLogs(selectedAgent.id)" :loading="logsLoading" style="margin-left: 8px;">
              Refresh
            </NButton>
          </h4>
          <div class="logs-container">
            <NScrollbar style="max-height: 400px;">
              <pre v-if="agentLogs" class="logs-content">{{ agentLogs }}</pre>
              <NEmpty v-else description="No logs available" size="small" />
            </NScrollbar>
            <div v-if="logsTruncated" class="logs-footer">
              <NText depth="3" size="small">Showing last 200 lines of {{ logsTotalLines }} total</NText>
            </div>
          </div>
        </div>
      </NDrawerContent>
    </NDrawer>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.agents-view {
  height: calc(100 * var(--vh));
  display: flex;
  flex-direction: column;
}

.agents-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
}

.empty-state {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 300px;
}

.detail-content {
  h4 {
    margin: 20px 0 10px;
    font-size: 14px;
    font-weight: 600;
    color: var(--text-color-secondary);
    &:first-child {
      margin-top: 0;
    }
  }
}

.logs-container {
  background: #1a1a1a;
  border-radius: 6px;
  padding: 12px;
  font-family: 'SF Mono', Monaco, 'Courier New', monospace;
  font-size: 12px;
}

.logs-content {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-all;
  color: #e0e0e0;
  line-height: 1.5;
}

.logs-footer {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid #333;
}
</style>

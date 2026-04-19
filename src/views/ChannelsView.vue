<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  NButton,
  NCard,
  NCollapse,
  NCollapseItem,
  NDivider,
  NEmpty,
  NSelect,
  NSpin,
  NTag,
  useMessage,
} from 'naive-ui'
import { useI18n } from 'vue-i18n'
import PlatformSettings from '@/components/settings/PlatformSettings.vue'
import {
  fetchAgents,
  fetchAgentChannelOptions,
  saveAgentChannelBindings,
  type AgentInfo,
  type AgentPlatformConfig,
  type ChannelOptionGroup,
} from '@/api/agents'
import { updateConfigSection } from '@/api/config'
import { useSettingsStore } from '@/stores/settings'

const settingsStore = useSettingsStore()
const message = useMessage()
const { t } = useI18n()

const loading = ref(true)
const agents = ref<AgentInfo[]>([])
const channelGroupsByAgent = ref<Record<string, ChannelOptionGroup[]>>({})
const savingAgents = ref<Record<string, boolean>>({})
const editableAgentBindings = ref<Record<string, Record<string, string[]>>>({})

function cloneBindings(bindings?: Record<string, string[]>) {
  return JSON.parse(JSON.stringify(bindings || {})) as Record<string, string[]>
}

function normalizeBindings(bindings?: Record<string, string[]>) {
  const next = cloneBindings(bindings)
  for (const key of Object.keys(next)) {
    next[key] = [...new Set((next[key] || []).filter(Boolean))]
    if (!next[key].length) delete next[key]
  }
  return next
}

function initEditableAgentBindings() {
  const next: Record<string, Record<string, string[]>> = {}
  for (const agent of agents.value) {
    next[agent.id] = normalizeBindings(agent.channel_bindings)
  }
  editableAgentBindings.value = next
}

function getEditableAgentBinding(agentId: string, platform: string): string[] {
  if (!editableAgentBindings.value[agentId]) {
    editableAgentBindings.value[agentId] = {}
  }
  if (!editableAgentBindings.value[agentId][platform]) {
    editableAgentBindings.value[agentId][platform] = []
  }
  return editableAgentBindings.value[agentId][platform]
}

function setEditableAgentBinding(agentId: string, platform: string, values: string[]) {
  if (!editableAgentBindings.value[agentId]) {
    editableAgentBindings.value[agentId] = {}
  }
  editableAgentBindings.value[agentId][platform] = [...new Set((values || []).filter(Boolean))]
}

async function loadChannelOptionsByAgent(agentList: AgentInfo[]) {
  const entries = await Promise.all(agentList.map(async (agent) => {
    const groups = await fetchAgentChannelOptions(agent.id)
    return [agent.id, groups] as const
  }))
  channelGroupsByAgent.value = Object.fromEntries(entries)
}

async function loadData() {
  loading.value = true
  try {
    await settingsStore.fetchSettings()
    const fetchedAgents = await fetchAgents()
    agents.value = fetchedAgents
    await loadChannelOptionsByAgent(fetchedAgents)
    initEditableAgentBindings()
  } catch (err: any) {
    console.error('Failed to load channel page data:', err)
    message.error(err.message || t('channelsPage.loadFailed'))
  } finally {
    loading.value = false
  }
}

function groupChannelMap(groups: ChannelOptionGroup[]) {
  return Object.fromEntries(groups.map(group => [group.platform, group]))
}

function getAgentChannelGroups(agentId: string) {
  return channelGroupsByAgent.value[agentId] || []
}

function getAgentGroupMap(agentId: string) {
  return groupChannelMap(getAgentChannelGroups(agentId))
}

function getVisiblePlatforms(agentId: string) {
  return getAgentChannelGroups(agentId).map(group => group.platform)
}

function platformLabel(platform: string) {
  const found = Object.values(channelGroupsByAgent.value)
    .flat()
    .find(group => group.platform === platform)
  return found?.label || platform
}

function sourceLabel(source: string) {
  return source.split('.').slice(-1)[0]
}

function looksLikeRawChannelId(value: string) {
  const trimmed = String(value || '').trim()
  return /^[-\w:@.]{8,}$/.test(trimmed)
}

function maskChannelId(value: string) {
  const trimmed = String(value || '').trim()
  if (trimmed.length <= 10) return trimmed
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`
}

function displayChannelTitle(platform: string, channel: { label: string; value: string; source: string }) {
  if (channel.label && channel.label !== channel.value) return channel.label
  if (looksLikeRawChannelId(channel.value)) {
    return `${platformLabel(platform)} ${t('channelsPage.channelFallbackName')}`
  }
  return channel.value
}

function getChannelOptionLabel(platform: string, channel: { label: string; value: string; source: string }) {
  const title = displayChannelTitle(platform, channel)
  if (title !== channel.value) return `${title} · ${sourceLabel(channel.source)}`
  return `${title} · ${maskChannelId(channel.value)}`
}

function getPlatformOptions(agentId: string, platform: string) {
  const group = getAgentGroupMap(agentId)[platform]
  return (group?.channels || []).map(channel => ({
    label: getChannelOptionLabel(platform, channel),
    value: channel.value,
  }))
}

function getAgentPlatformCredentials(agent: AgentInfo, platform: string): Record<string, any> {
  return agent.platform_configs?.[platform]?.credentials || {}
}

function isPlatformConnectedForAgent(agent: AgentInfo, platform: string) {
  const creds = getAgentPlatformCredentials(agent, platform)
  switch (platform) {
    case 'telegram':
    case 'discord':
    case 'slack':
    case 'matrix':
      return Boolean(creds.token)
    case 'weixin':
      if (creds.token && creds.extra?.account_id) return true
      return Array.isArray(creds.extra?.accounts)
        && creds.extra.accounts.some((entry: Record<string, any>) => entry?.account_id && entry?.token)
    case 'feishu':
      return Boolean(creds.extra?.app_id && creds.extra?.app_secret)
    case 'dingtalk':
      return Boolean((creds.extra?.client_id || creds.extra?.app_key) && creds.extra?.client_secret)
    case 'wecom':
      return Boolean(creds.extra?.bot_id && creds.extra?.secret)
    case 'whatsapp':
      return Boolean(creds.enabled)
    default:
      return false
  }
}

function hasChannelSources(agentId: string, platform: string) {
  return Boolean(getAgentGroupMap(agentId)[platform]?.channels?.length)
}

function statusType(agent: AgentInfo, platform: string) {
  if (hasChannelSources(agent.id, platform)) return 'success'
  if (isPlatformConnectedForAgent(agent, platform)) return 'warning'
  return 'default'
}

function statusLabel(agent: AgentInfo, platform: string) {
  if (hasChannelSources(agent.id, platform)) return t('channelsPage.status.ready')
  if (isPlatformConnectedForAgent(agent, platform)) return t('channelsPage.status.connected')
  return t('channelsPage.status.notConnected')
}

function platformPickerHelp(agent: AgentInfo, platform: string) {
  if (hasChannelSources(agent.id, platform)) return ''
  if (isPlatformConnectedForAgent(agent, platform)) return t('channelsPage.platformNeedsChannels')
  return t('channelsPage.platformNeedsConnection')
}

const totalChannels = computed(() =>
  Object.values(channelGroupsByAgent.value).flat().reduce((sum, group) => sum + group.channels.length, 0),
)

const configuredAgentsCount = computed(() =>
  agents.value.filter(agent => Object.keys(agent.channel_bindings || {}).length > 0).length,
)

const readyPlatformsCount = computed(() =>
  agents.value.filter(agent => getVisiblePlatforms(agent.id).length > 0).length,
)

const connectedPlatformsCount = computed(() =>
  agents.value.filter(agent => getVisiblePlatforms(agent.id).some(platform => isPlatformConnectedForAgent(agent, platform))).length,
)

const sourcedPlatformsCount = computed(() =>
  agents.value.filter(agent => getVisiblePlatforms(agent.id).length > 0).length,
)

const nextGuideStep = computed(() => {
  if (connectedPlatformsCount.value === 0) return 'connect'
  if (sourcedPlatformsCount.value === 0) return 'sources'
  return 'routing'
})

const agentCards = computed(() => {
  return [...agents.value]
    .sort((a, b) => {
      const aCount = Object.values(a.channel_bindings || {}).reduce((sum, values) => sum + values.length, 0)
      const bCount = Object.values(b.channel_bindings || {}).reduce((sum, values) => sum + values.length, 0)
      return bCount - aCount || a.name.localeCompare(b.name)
    })
    .map(agent => {
      const route = [agent.provider, agent.model].filter(Boolean).join(' / ')
      const boundPlatforms = Object.entries(editableAgentBindings.value[agent.id] || {})
        .map(([platform, values]) => ({
          platform,
          label: platformLabel(platform),
          values,
        }))
        .filter(item => item.values.length > 0)

      return {
        ...agent,
        route,
        boundPlatforms,
        totalBindings: boundPlatforms.reduce((sum, item) => sum + item.values.length, 0),
      }
    })
})

function findChannel(agentId: string, platform: string, channelValue: string) {
  return getAgentGroupMap(agentId)[platform]?.channels.find(channel => channel.value === channelValue) || null
}

function channelPillLabel(agentId: string, platform: string, channelValue: string) {
  const found = findChannel(agentId, platform, channelValue)
  if (!found) return looksLikeRawChannelId(channelValue) ? `${platformLabel(platform)} · ${maskChannelId(channelValue)}` : channelValue
  return displayChannelTitle(platform, found)
}

async function handleSaveAgent(agentId: string) {
  savingAgents.value[agentId] = true
  try {
    const target = agents.value.find(agent => agent.id === agentId)
    if (!target) return

    const nextBindings = normalizeBindings(editableAgentBindings.value[agentId])

    if (target.id === 'hermes-main') {
      const response = await updateConfigSection('agent', { channel_bindings: nextBindings })
      target.channel_bindings = response.values?.channel_bindings || nextBindings
    } else {
      const savedAgent = await saveAgentChannelBindings(target.id, nextBindings)
      target.channel_bindings = savedAgent.channel_bindings || nextBindings
    }
    initEditableAgentBindings()
    message.success(t('channelsPage.agentBindingsSaved'))
  } catch (err: any) {
    console.error('Failed to save agent channel bindings:', err)
    message.error(err.message || t('channelsPage.agentBindingsSaveFailed'))
  } finally {
    delete savingAgents.value[agentId]
  }
}

async function handlePlatformConfigsUpdated(agentId: string, platformConfigs: Record<string, AgentPlatformConfig>) {
  const target = agents.value.find(agent => agent.id === agentId)
  if (!target) return

  target.platform_configs = JSON.parse(JSON.stringify(platformConfigs)) as Record<string, AgentPlatformConfig>

  try {
    const groups = await fetchAgentChannelOptions(agentId)
    channelGroupsByAgent.value = {
      ...channelGroupsByAgent.value,
      [agentId]: groups,
    }
  } catch (err) {
    console.error(`Failed to refresh channel options for agent ${agentId}:`, err)
  }
}

const weixinConnected = computed(() =>
  agents.value.some(agent => isPlatformConnectedForAgent(agent, 'weixin')),
)

onMounted(loadData)
</script>

<template>
  <div class="channels-view">
    <header class="page-header">
      <div>
        <h2 class="header-title">{{ t('sidebar.channels') }}</h2>
        <p class="header-subtitle">{{ t('channelsPage.subtitleAgentFirst') }}</p>
      </div>
      <NButton tertiary @click="loadData">
        {{ t('common.refresh') }}
      </NButton>
    </header>

    <div class="channels-content">
      <NSpin :show="loading || settingsStore.loading" size="large" :description="t('common.loading')">
        <section class="guide-panel">
          <NCard class="guide-card">
            <div class="guide-top">
              <div>
                <div class="guide-title">{{ t('channelsPage.agentGuideTitle') }}</div>
                <div class="guide-subtitle">{{ t('channelsPage.agentGuideSubtitle') }}</div>
              </div>
              <div v-if="weixinConnected" class="guide-highlight">
                <NTag type="success" round>{{ t('channelsPage.weixinReadyTag') }}</NTag>
                <span>{{ t('channelsPage.weixinReadyHint') }}</span>
              </div>
            </div>

            <div class="summary-grid compact">
              <NCard class="summary-card" size="small">
                <div class="summary-label">{{ t('channelsPage.summary.totalChannels') }}</div>
                <div class="summary-value">{{ totalChannels }}</div>
              </NCard>
              <NCard class="summary-card" size="small">
                <div class="summary-label">{{ t('channelsPage.summary.readyPlatforms') }}</div>
                <div class="summary-value">{{ readyPlatformsCount }}</div>
              </NCard>
              <NCard class="summary-card" size="small">
                <div class="summary-label">{{ t('channelsPage.summary.agentConfigured') }}</div>
                <div class="summary-value">{{ configuredAgentsCount }}</div>
              </NCard>
            </div>

            <div class="step-guide">
              <div class="step-guide-title">{{ t('channelsPage.guideTitle') }}</div>
              <div class="step-guide-grid">
                <div class="step-guide-card" :class="{ active: nextGuideStep === 'connect' }">
                  <div class="step-guide-label">{{ t('channelsPage.step.connectTitle') }}</div>
                  <div class="step-guide-text">
                    {{ t('channelsPage.step.connectText', { count: connectedPlatformsCount }) }}
                  </div>
                </div>
                <div class="step-guide-card" :class="{ active: nextGuideStep === 'sources' }">
                  <div class="step-guide-label">{{ t('channelsPage.step.channelsTitle') }}</div>
                  <div class="step-guide-text">
                    {{ t('channelsPage.step.channelsText', { count: sourcedPlatformsCount }) }}
                  </div>
                </div>
                <div class="step-guide-card" :class="{ active: nextGuideStep === 'routing' }">
                  <div class="step-guide-label">{{ t('channelsPage.step.bindTitle') }}</div>
                  <div class="step-guide-text">
                    {{ t('channelsPage.step.bindText') }}
                  </div>
                </div>
              </div>
            </div>
          </NCard>
        </section>

        <section class="agent-layout">
          <div class="agent-column full-width">
            <NCard class="section-card" :title="t('channelsPage.agentRoutingTitle')">
              <div class="agent-list">
                <NCard
                  v-for="agent in agentCards"
                  :key="agent.id"
                  size="small"
                  class="agent-routing-card"
                >
                  <template #header>
                    <div class="agent-head">
                      <div>
                        <div class="agent-name-row">
                          <span class="agent-name">{{ agent.name }}</span>
                          <NTag size="small" round type="info">{{ agent.totalBindings }} {{ t('channelsPage.bindingsUnit') }}</NTag>
                        </div>
                        <div class="agent-meta">
                          <span v-if="agent.category">{{ agent.category }}</span>
                          <span v-if="agent.route">{{ agent.route }}</span>
                        </div>
                      </div>
                    </div>
                  </template>

                  <div class="bound-preview">
                    <div v-if="agent.boundPlatforms.length" class="bound-platforms">
                      <div
                        v-for="group in agent.boundPlatforms"
                        :key="`${agent.id}:${group.platform}`"
                        class="bound-platform-block"
                      >
                        <div class="bound-platform-title">{{ group.label }}</div>
                        <div class="bound-pill-list">
                          <NTag
                            v-for="channelValue in group.values"
                            :key="`${agent.id}:${group.platform}:${channelValue}`"
                            size="small"
                            round
                          >
                            {{ channelPillLabel(agent.id, group.platform, channelValue) }}
                          </NTag>
                        </div>
                      </div>
                    </div>
                    <div v-else class="empty-inline">{{ t('channelsPage.noAgentChannels') }}</div>
                  </div>

                  <NDivider />

                  <div class="agent-editor">
                    <div
                      v-for="platform in getVisiblePlatforms(agent.id)"
                      :key="`${agent.id}:${platform}`"
                      class="platform-picker"
                    >
                      <label class="picker-label">
                        <span>{{ platformLabel(platform) }}</span>
                        <NTag size="small" :type="statusType(agent, platform)" round>{{ statusLabel(agent, platform) }}</NTag>
                      </label>
                      <NSelect
                        :value="getEditableAgentBinding(agent.id, platform)"
                        multiple
                        filterable
                        clearable
                        max-tag-count="responsive"
                        :options="getPlatformOptions(agent.id, platform)"
                        :placeholder="t('channelsPage.pickChannelsPlaceholder')"
                        :disabled="!hasChannelSources(agent.id, platform)"
                        @update:value="setEditableAgentBinding(agent.id, platform, $event)"
                      />
                      <div v-if="!hasChannelSources(agent.id, platform)" class="picker-help">
                        {{ platformPickerHelp(agent, platform) }}
                      </div>
                    </div>

                    <div class="agent-actions">
                      <NButton
                        type="primary"
                        :loading="!!savingAgents[agent.id]"
                        @click="handleSaveAgent(agent.id)"
                      >
                        {{ t('channelsPage.saveAgentBindings') }}
                      </NButton>
                    </div>
                  </div>

                  <NDivider />

                  <NCollapse>
                    <NCollapseItem :title="t('channelsPage.advancedTitle')" :name="`${agent.id}-advanced`">
                      <div class="advanced-inline-tip">{{ t('channelsPage.advancedInlineHint') }}</div>
                      <PlatformSettings
                        :agent-id="agent.id"
                        :platform-configs="agent.platform_configs || {}"
                        @platform-configs-updated="handlePlatformConfigsUpdated(agent.id, $event)"
                      />
                    </NCollapseItem>
                  </NCollapse>
                </NCard>
              </div>

              <NEmpty v-if="!agentCards.length" :description="t('channelsPage.noAgents')" />
            </NCard>
          </div>
        </section>
      </NSpin>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.channels-view {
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

.header-title {
  margin: 0;
}

.header-subtitle {
  margin: 8px 0 0;
  color: var(--n-text-color-3);
  font-size: 14px;
}

.channels-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
}

.guide-panel {
  margin-bottom: 16px;
}

.guide-card,
.section-card,
.agent-routing-card {
  border-radius: 20px;
}

.guide-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}

.guide-title {
  font-size: 20px;
  font-weight: 700;
}

.guide-subtitle {
  margin-top: 8px;
  color: var(--n-text-color-3);
  font-size: 14px;
}

.guide-highlight {
  padding: 12px 14px;
  border-radius: 14px;
  background: color-mix(in srgb, var(--n-success-color-suppl) 65%, transparent);
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  margin-top: 16px;
}

.summary-grid.compact {
  margin-bottom: 0;
}

.step-guide {
  margin-top: 18px;
}

.step-guide-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--n-text-color-secondary);
  margin-bottom: 10px;
}

.step-guide-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.step-guide-card {
  border-radius: 16px;
  padding: 14px;
  background: var(--n-color-embedded);
  border: 1px solid transparent;
}

.step-guide-card.active {
  border-color: color-mix(in srgb, var(--n-primary-color) 45%, transparent);
  background: color-mix(in srgb, var(--n-primary-color-suppl) 35%, transparent);
}

.step-guide-label {
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 6px;
}

.step-guide-text {
  color: var(--n-text-color-3);
  font-size: 13px;
  line-height: 1.5;
}

.summary-card {
  border-radius: 18px;
}

.summary-label {
  color: var(--n-text-color-3);
  font-size: 13px;
  margin-bottom: 8px;
}

.summary-value {
  font-size: 28px;
  font-weight: 700;
  line-height: 1;
}

.agent-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  align-items: start;
  margin-top: 16px;
}

.agent-column.full-width {
  grid-column: 1 / -1;
  min-width: 0;
}

.agent-list {
  display: grid;
  gap: 12px;
}

.agent-head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}

.agent-name-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.agent-name,
.bound-platform-title {
  font-weight: 700;
}

.agent-meta,
.picker-help,
.empty-inline,
.advanced-inline-tip {
  color: var(--n-text-color-3);
  font-size: 13px;
  line-height: 1.5;
}

.bound-preview {
  display: grid;
  gap: 10px;
}

.bound-platforms {
  display: grid;
  gap: 10px;
}

.bound-platform-block {
  padding: 12px 14px;
  border-radius: 14px;
  background: var(--n-color-embedded);
}

.bound-pill-list {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
}

.agent-editor {
  display: grid;
  gap: 12px;
}

.platform-picker {
  display: grid;
  gap: 8px;
}

.picker-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
}

.agent-actions {
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 1100px) {
  .summary-grid,
  .step-guide-grid {
    grid-template-columns: 1fr;
  }

  .guide-top {
    flex-direction: column;
  }
}
</style>

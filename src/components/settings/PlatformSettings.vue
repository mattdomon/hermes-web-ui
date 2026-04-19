<script setup lang="ts">
import { computed, ref, onUnmounted, watch } from 'vue'
import { NSwitch, NInput, NButton, NSpin, NTag, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  fetchAgentPlatformConfigs,
  fetchAgentWeixinQrCode,
  pollAgentWeixinQrStatus,
  saveAgentPlatformConfig,
  type AgentPlatformConfig,
} from '@/api/agents'
import PlatformCard from './PlatformCard.vue'
import SettingRow from './SettingRow.vue'

const props = defineProps<{
  agentId?: string
  platformConfigs?: Record<string, AgentPlatformConfig>
}>()
const emit = defineEmits<{
  (e: 'platform-configs-updated', value: Record<string, AgentPlatformConfig>): void
}>()

const message = useMessage()
const { t } = useI18n()

const savingCreds = ref(false)
const savingChannels = ref(false)
const wxQrId = ref('')
const wxQrStatus = ref<'idle' | 'loading' | 'waiting' | 'scaned' | 'confirmed' | 'error' | 'expired'>('idle')
const localPlatformConfigs = ref<Record<string, AgentPlatformConfig>>({})
let wxPollTimer: ReturnType<typeof setTimeout> | null = null

interface WeixinAccountEntry {
  account_id?: string
  token?: string
  base_url?: string
  cdn_base_url?: string
}

function clonePlatformConfigs(configs?: Record<string, AgentPlatformConfig>) {
  return JSON.parse(JSON.stringify(configs || {})) as Record<string, AgentPlatformConfig>
}

function normalizeWeixinAccountEntry(value: unknown): WeixinAccountEntry | null {
  if (!value || typeof value !== 'object') return null
  const entry = value as Record<string, unknown>
  const account_id = String(entry.account_id || '').trim()
  const token = String(entry.token || '').trim()
  const base_url = String(entry.base_url || '').trim().replace(/\/+$/, '')
  const cdn_base_url = String(entry.cdn_base_url || '').trim().replace(/\/+$/, '')
  if (!account_id && !token) return null

  const normalized: WeixinAccountEntry = {}
  if (account_id) normalized.account_id = account_id
  if (token) normalized.token = token
  if (base_url) normalized.base_url = base_url
  if (cdn_base_url) normalized.cdn_base_url = cdn_base_url
  return normalized
}

function mergeWeixinAccountEntries(...groups: unknown[]): WeixinAccountEntry[] {
  const merged = new Map<string, WeixinAccountEntry>()
  const anonymous: WeixinAccountEntry[] = []

  for (const group of groups) {
    const entries = Array.isArray(group) ? group : [group]
    for (const rawEntry of entries) {
      const entry = normalizeWeixinAccountEntry(rawEntry)
      if (!entry) continue

      const key = entry.account_id || (entry.token ? `token:${entry.token}` : '')
      if (!key) {
        anonymous.push(entry)
        continue
      }

      const existing = merged.get(key) || {}
      merged.set(key, {
        account_id: existing.account_id || entry.account_id,
        token: existing.token || entry.token,
        base_url: existing.base_url || entry.base_url,
        cdn_base_url: existing.cdn_base_url || entry.cdn_base_url,
      })
    }
  }

  return [...merged.values(), ...anonymous]
}

function getWeixinAccountsFromCredentials(credentials: Record<string, any> | undefined): WeixinAccountEntry[] {
  const current = credentials && typeof credentials === 'object' ? credentials : {}
  const extra = current.extra && typeof current.extra === 'object'
    ? current.extra as Record<string, any>
    : {}

  return mergeWeixinAccountEntries(
    {
      account_id: extra.account_id,
      token: current.token || extra.token,
      base_url: extra.base_url,
      cdn_base_url: extra.cdn_base_url,
    },
    Array.isArray(extra.accounts) ? extra.accounts : [],
  )
}

function normalizeWeixinCredentials(credentials: Record<string, any> | undefined): Record<string, any> {
  const current = credentials && typeof credentials === 'object'
    ? JSON.parse(JSON.stringify(credentials))
    : {}
  const extra = current.extra && typeof current.extra === 'object'
    ? { ...current.extra }
    : {}
  const accountEntries = getWeixinAccountsFromCredentials(current)
  const preferredPrimaryId = String(extra.account_id || '').trim()
  const primaryEntry = preferredPrimaryId
    ? accountEntries.find(entry => entry.account_id === preferredPrimaryId) || accountEntries[0]
    : accountEntries[0]

  if (primaryEntry?.token) current.token = primaryEntry.token
  else delete current.token

  if (primaryEntry?.account_id) extra.account_id = primaryEntry.account_id
  else delete extra.account_id

  if (primaryEntry?.base_url) extra.base_url = primaryEntry.base_url
  else delete extra.base_url

  if (primaryEntry?.cdn_base_url) extra.cdn_base_url = primaryEntry.cdn_base_url
  else delete extra.cdn_base_url

  if (accountEntries.length > 0) extra.accounts = accountEntries
  else delete extra.accounts

  current.extra = extra
  return current
}

function mergeCredentials(current: Record<string, any>, patch: Record<string, any>) {
  const next = {
    ...current,
    ...patch,
  }

  if ((current.extra && typeof current.extra === 'object') || (patch.extra && typeof patch.extra === 'object')) {
    next.extra = {
      ...(current.extra && typeof current.extra === 'object' ? current.extra : {}),
      ...(patch.extra && typeof patch.extra === 'object' ? patch.extra : {}),
    }
  }

  return next
}

watch(() => props.platformConfigs, (configs) => {
  localPlatformConfigs.value = clonePlatformConfigs(configs)
}, { immediate: true, deep: true })

function getPlatformState(platform: string) {
  const current = localPlatformConfigs.value[platform] || {}
  const credentials = current.credentials || {}
  const normalizedCredentials = platform === 'weixin'
    ? normalizeWeixinCredentials(credentials)
    : credentials
  return {
    credentials: normalizedCredentials,
    settings: current.settings || {},
  }
}

async function refreshPlatformConfigs(showSuccess = false) {
  if (!props.agentId) return
  try {
    const latest = clonePlatformConfigs(await fetchAgentPlatformConfigs(props.agentId))
    localPlatformConfigs.value = latest
    emit('platform-configs-updated', latest)
    if (showSuccess) {
      message.success(t('settings.saved'))
    }
  } catch {
    if (showSuccess) {
      message.error(t('settings.saveFailed'))
    }
  }
}

async function savePlatform(platform: string, patch: { credentials?: Record<string, any>; settings?: Record<string, any> }) {
  if (!props.agentId) return
  const current = getPlatformState(platform)
  const previousConfigs = clonePlatformConfigs(localPlatformConfigs.value)
  const nextCredentials = patch.credentials
    ? (platform === 'weixin' ? patch.credentials : mergeCredentials(current.credentials, patch.credentials))
    : current.credentials
  const nextConfigs = {
    ...previousConfigs,
    [platform]: {
      credentials: platform === 'weixin'
        ? normalizeWeixinCredentials(nextCredentials)
        : nextCredentials,
      settings: patch.settings ? { ...current.settings, ...patch.settings } : current.settings,
    },
  }

  localPlatformConfigs.value = nextConfigs

  try {
    const response = await saveAgentPlatformConfig(props.agentId, platform, nextConfigs[platform])
    const savedConfigs = clonePlatformConfigs(response.platform_configs)
    localPlatformConfigs.value = savedConfigs
    emit('platform-configs-updated', savedConfigs)
    message.success(t('settings.saved'))
  } catch {
    localPlatformConfigs.value = previousConfigs
    message.error(t('settings.saveFailed'))
  }
}

async function saveChannel(platform: string, values: Record<string, any>) {
  savingChannels.value = true
  try {
    await savePlatform(platform, { settings: values })
  } finally {
    savingChannels.value = false
  }
}

async function saveCredentials(platform: string, values: Record<string, any>) {
  savingCreds.value = true
  try {
    await savePlatform(platform, { credentials: values })
  } finally {
    savingCreds.value = false
  }
}

function getCreds(key: string) {
  return getPlatformState(key).credentials
}

function getSettings(key: string) {
  return getPlatformState(key).settings
}

const weixinAccounts = computed(() => getWeixinAccountsFromCredentials(getCreds('weixin')))
const primaryWeixinAccountId = computed(() => String(getCreds('weixin').extra?.account_id || weixinAccounts.value[0]?.account_id || '').trim())

function buildWeixinCredentialsState(
  accountEntries: WeixinAccountEntry[],
  primaryAccountId?: string,
  fallback?: Record<string, any>,
) {
  const fallbackCredentials = fallback && typeof fallback === 'object' ? fallback : getCreds('weixin')
  const fallbackExtra = fallbackCredentials.extra && typeof fallbackCredentials.extra === 'object'
    ? fallbackCredentials.extra as Record<string, any>
    : {}
  const normalizedAccounts = mergeWeixinAccountEntries(accountEntries)
  const nextPrimary = String(primaryAccountId || '').trim()
    ? normalizedAccounts.find(entry => entry.account_id === String(primaryAccountId || '').trim()) || normalizedAccounts[0]
    : normalizedAccounts[0]

  return normalizeWeixinCredentials({
    ...fallbackCredentials,
    token: nextPrimary?.token || '',
    extra: {
      ...fallbackExtra,
      account_id: nextPrimary?.account_id || '',
      base_url: nextPrimary?.base_url || '',
      cdn_base_url: nextPrimary?.cdn_base_url || '',
      accounts: normalizedAccounts,
    },
  })
}

async function setPrimaryWeixinAccount(accountId: string) {
  const nextCredentials = buildWeixinCredentialsState(weixinAccounts.value, accountId)
  await saveCredentials('weixin', nextCredentials)
}

async function removeWeixinAccount(accountId: string) {
  const remaining = weixinAccounts.value.filter(entry => entry.account_id !== accountId)
  const nextPrimaryAccountId = primaryWeixinAccountId.value === accountId
    ? String(remaining[0]?.account_id || '')
    : primaryWeixinAccountId.value
  const nextCredentials = buildWeixinCredentialsState(remaining, nextPrimaryAccountId)
  await saveCredentials('weixin', nextCredentials)
}

async function saveWeixinPrimaryCredentials(patch: Partial<WeixinAccountEntry>) {
  const currentCredentials = getCreds('weixin')
  const currentPrimaryId = primaryWeixinAccountId.value
  const currentPrimary = normalizeWeixinAccountEntry({
    account_id: currentPrimaryId || currentCredentials.extra?.account_id,
    token: currentCredentials.token,
    base_url: currentCredentials.extra?.base_url,
    cdn_base_url: currentCredentials.extra?.cdn_base_url,
  }) || {}

  const nextPrimary = normalizeWeixinAccountEntry({
    ...currentPrimary,
    ...patch,
  }) || {}
  const remainingAccounts = weixinAccounts.value.filter(entry => entry.account_id !== currentPrimaryId)
  const nextAccounts = mergeWeixinAccountEntries([nextPrimary], remainingAccounts)
  const nextCredentials = buildWeixinCredentialsState(
    nextAccounts,
    String(nextPrimary.account_id || nextAccounts[0]?.account_id || ''),
    currentCredentials,
  )
  await saveCredentials('weixin', nextCredentials)
}

async function startWeixinQrLogin() {
  if (!props.agentId) return
  wxQrStatus.value = 'loading'
  wxQrId.value = ''
  stopWeixinPoll()

  try {
    const data = await fetchAgentWeixinQrCode(props.agentId)
    wxQrId.value = data.qrcode
    window.open(data.qrcode_url, '_blank')
    wxQrStatus.value = 'waiting'
    pollWeixinStatus()
  } catch (err: any) {
    wxQrStatus.value = 'error'
    message.error(err.message || t('platform.qrFetching'))
  }
}

function pollWeixinStatus() {
  if (!props.agentId || !wxQrId.value) return
  wxPollTimer = setTimeout(async () => {
    try {
      const data = await pollAgentWeixinQrStatus(props.agentId!, wxQrId.value)
      if (data.status === 'wait') {
        pollWeixinStatus()
      } else if (data.status === 'scaned') {
        wxQrStatus.value = 'scaned'
        pollWeixinStatus()
      } else if (data.status === 'expired') {
        wxQrStatus.value = 'expired'
      } else if (data.status === 'confirmed') {
        wxQrStatus.value = 'confirmed'
        await refreshPlatformConfigs(true)
      }
    } catch {
      pollWeixinStatus()
    }
  }, 3000)
}

function stopWeixinPoll() {
  if (wxPollTimer) {
    clearTimeout(wxPollTimer)
    wxPollTimer = null
  }
}

onUnmounted(() => {
  stopWeixinPoll()
})

const platforms = [
  { key: 'telegram', name: 'Telegram', icon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0z"/></svg>' },
  { key: 'discord', name: 'Discord', icon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152z"/></svg>' },
  { key: 'slack', name: 'Slack', icon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523z"/></svg>' },
  { key: 'whatsapp', name: 'WhatsApp', icon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967z"/></svg>' },
  { key: 'matrix', name: 'Matrix', icon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M.632.55v22.9H2.28V24H0V0h2.28v.55z"/></svg>' },
  { key: 'feishu', name: 'Feishu', icon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.59 3.41a2.25 2.25 0 0 1 3.182 0z"/></svg>' },
  { key: 'weixin', name: 'Weixin', icon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8.691 2.188C3.891 2.188 0 5.476 0 9.53z"/></svg>' },
  { key: 'wecom', name: 'WeCom', icon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8.691 2.188C3.891 2.188 0 5.476 0 9.53z"/></svg>' },
]
</script>

<template>
  <section class="settings-section">
    <PlatformCard
      v-for="p in platforms"
      :key="p.key"
      :name="p.name"
      :icon="p.icon"
      :config="getSettings(p.key)"
      :credentials="getCreds(p.key)"
    >
      <template v-if="p.key === 'telegram'">
        <SettingRow :label="t('platform.botToken')" :hint="t('platform.botTokenHint')">
          <NInput :value="getCreds('telegram').token || ''" clearable size="small" class="input-lg" placeholder="123456:ABC-DEF..." @update:value="v => saveCredentials('telegram', { token: v })" />
        </SettingRow>
        <SettingRow :label="t('platform.requireMention')" :hint="t('platform.requireMentionGroup')">
          <NSwitch :value="getSettings('telegram').require_mention" @update:value="v => saveChannel('telegram', { require_mention: v })" />
        </SettingRow>
        <SettingRow :label="t('platform.freeResponseChats')" :hint="t('platform.freeResponseChatsHint')">
          <NInput :value="getSettings('telegram').free_response_chats || ''" size="small" placeholder="chat_id1,chat_id2" @update:value="v => saveChannel('telegram', { free_response_chats: v })" />
        </SettingRow>
      </template>

      <template v-else-if="p.key === 'discord'">
        <SettingRow :label="t('platform.botToken')" :hint="t('platform.botTokenHint')">
          <NInput :value="getCreds('discord').token || ''" clearable size="small" class="input-lg" placeholder="Bot token..." @update:value="v => saveCredentials('discord', { token: v })" />
        </SettingRow>
        <SettingRow :label="t('platform.freeResponseChannels')" :hint="t('platform.freeResponseChannelsHint')">
          <NInput :value="getSettings('discord').free_response_channels || ''" size="small" placeholder="channel_id1,channel_id2" @update:value="v => saveChannel('discord', { free_response_channels: v })" />
        </SettingRow>
      </template>

      <template v-else-if="p.key === 'slack'">
        <SettingRow :label="t('platform.botToken')" :hint="t('platform.botTokenHint')">
          <NInput :value="getCreds('slack').token || ''" clearable size="small" class="input-lg" placeholder="xoxb-..." @update:value="v => saveCredentials('slack', { token: v })" />
        </SettingRow>
        <SettingRow :label="t('platform.freeResponseChannels')" :hint="t('platform.freeResponseChannelsHint')">
          <NInput :value="getSettings('slack').free_response_channels || ''" size="small" placeholder="channel_id1,channel_id2" @update:value="v => saveChannel('slack', { free_response_channels: v })" />
        </SettingRow>
      </template>

      <template v-else-if="p.key === 'whatsapp'">
        <SettingRow :label="t('platform.waEnabled')" :hint="t('platform.waEnabledHint')">
          <NSwitch :value="getCreds('whatsapp').enabled" @update:value="v => saveCredentials('whatsapp', { enabled: v })" />
        </SettingRow>
      </template>

      <template v-else-if="p.key === 'matrix'">
        <SettingRow :label="t('platform.accessToken')" :hint="t('platform.accessTokenHint')">
          <NInput :value="getCreds('matrix').token || ''" clearable size="small" class="input-lg" placeholder="syt_..." @update:value="v => saveCredentials('matrix', { token: v })" />
        </SettingRow>
      </template>

      <template v-else-if="p.key === 'feishu'">
        <SettingRow :label="t('platform.appId')" :hint="t('platform.appIdHint')">
          <NInput :value="getCreds('feishu').extra?.app_id || ''" clearable size="small" class="input-lg" placeholder="cli_..." @update:value="v => saveCredentials('feishu', { extra: { ...getCreds('feishu').extra, app_id: v } })" />
        </SettingRow>
      </template>

      <template v-else-if="p.key === 'weixin'">
        <div class="weixin-qr-section">
          <NButton
            v-if="wxQrStatus === 'idle' || wxQrStatus === 'error' || wxQrStatus === 'expired' || wxQrStatus === 'confirmed'"
            type="primary"
            size="small"
            @click="startWeixinQrLogin"
          >
            {{ wxQrStatus === 'confirmed' ? t('platform.qrRelogin') : t('platform.qrLogin') }}
          </NButton>
          <div v-if="wxQrStatus === 'loading'" class="weixin-qr-loading">
            <NSpin size="small" />
            <span>{{ t('platform.qrFetching') }}</span>
          </div>
          <div v-if="wxQrStatus === 'waiting' || wxQrStatus === 'scaned'" class="weixin-qr-hint">
            {{ wxQrStatus === 'scaned' ? t('platform.qrScanedHint') : t('platform.qrScanHint') }}
          </div>
        </div>

        <div class="weixin-account-pool">
          <div class="weixin-account-pool-head">
            <div>
              <div class="weixin-account-pool-title">{{ t('platform.weixinBots') }}</div>
              <div class="weixin-account-pool-hint">{{ t('platform.weixinBotsHint') }}</div>
            </div>
            <NTag size="small" round>{{ weixinAccounts.length }}</NTag>
          </div>

          <div v-if="weixinAccounts.length" class="weixin-account-list">
            <div
              v-for="account in weixinAccounts"
              :key="account.account_id || account.token"
              class="weixin-account-item"
              :class="{ primary: account.account_id === primaryWeixinAccountId }"
            >
              <div class="weixin-account-item-main">
                <div class="weixin-account-id">{{ account.account_id || '-' }}</div>
                <div class="weixin-account-base">{{ account.base_url || 'https://ilinkai.weixin.qq.com' }}</div>
              </div>
              <div class="weixin-account-actions">
                <NTag v-if="account.account_id === primaryWeixinAccountId" size="small" type="success" round>
                  {{ t('platform.weixinPrimary') }}
                </NTag>
                <NButton
                  v-else
                  size="tiny"
                  quaternary
                  @click="setPrimaryWeixinAccount(String(account.account_id || ''))"
                >
                  {{ t('platform.weixinSetPrimary') }}
                </NButton>
                <NButton
                  size="tiny"
                  quaternary
                  type="error"
                  @click="removeWeixinAccount(String(account.account_id || ''))"
                >
                  {{ t('common.delete') }}
                </NButton>
              </div>
            </div>
          </div>

          <div v-else class="weixin-account-empty">
            {{ t('platform.weixinNoBots') }}
          </div>
        </div>

        <SettingRow :label="t('platform.weixinPrimaryToken')" :hint="t('platform.weixinPrimaryTokenHint')">
          <NInput :value="getCreds('weixin').token || ''" clearable size="small" class="input-lg" placeholder="Token" @update:value="v => saveWeixinPrimaryCredentials({ token: v })" />
        </SettingRow>
        <SettingRow :label="t('platform.weixinPrimaryAccountId')" :hint="t('platform.weixinPrimaryAccountIdHint')">
          <NInput :value="getCreds('weixin').extra?.account_id || ''" clearable size="small" class="input-lg" placeholder="Account ID" @update:value="v => saveWeixinPrimaryCredentials({ account_id: v })" />
        </SettingRow>
      </template>

      <template v-else-if="p.key === 'wecom'">
        <SettingRow :label="t('platform.botId')" :hint="t('platform.botIdHint')">
          <NInput :value="getCreds('wecom').extra?.bot_id || ''" clearable size="small" class="input-lg" placeholder="Bot ID" @update:value="v => saveCredentials('wecom', { extra: { ...getCreds('wecom').extra, bot_id: v } })" />
        </SettingRow>
      </template>
    </PlatformCard>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.settings-section {
  margin-top: 16px;
}

.weixin-qr-section {
  margin-top: 12px;
  margin-bottom: 12px;
}

.weixin-qr-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  color: $text-muted;
  font-size: 13px;
}

.weixin-qr-hint {
  font-size: 13px;
  color: $text-secondary;
}

.weixin-account-pool {
  margin-bottom: 12px;
  padding: 12px;
  border: 1px solid rgba($text-secondary, 0.12);
  border-radius: 12px;
  background: rgba($bg-card, 0.9);
}

.weixin-account-pool-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.weixin-account-pool-title {
  font-size: 13px;
  font-weight: 600;
  color: $text-primary;
}

.weixin-account-pool-hint {
  margin-top: 4px;
  font-size: 12px;
  color: $text-secondary;
}

.weixin-account-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.weixin-account-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba($text-secondary, 0.12);
  background: rgba($bg-card, 0.96);
}

.weixin-account-item.primary {
  border-color: rgba($success, 0.35);
  box-shadow: inset 0 0 0 1px rgba($success, 0.15);
}

.weixin-account-item-main {
  min-width: 0;
}

.weixin-account-id {
  font-size: 13px;
  font-weight: 600;
  color: $text-primary;
  word-break: break-all;
}

.weixin-account-base {
  margin-top: 4px;
  font-size: 12px;
  color: $text-secondary;
  word-break: break-all;
}

.weixin-account-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.weixin-account-empty {
  font-size: 12px;
  color: $text-secondary;
}
</style>

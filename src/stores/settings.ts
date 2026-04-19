import { defineStore } from 'pinia'
import { ref } from 'vue'
import * as configApi from '@/api/config'
import type { DisplayConfig, AgentConfig, MemoryConfig, SessionResetConfig, PrivacyConfig } from '@/api/config'

export const useSettingsStore = defineStore('settings', () => {
  const loading = ref(false)
  const saving = ref(false)

  const display = ref<DisplayConfig>({})
  const agent = ref<AgentConfig>({})
  const memory = ref<MemoryConfig>({})
  const sessionReset = ref<SessionResetConfig>({})
  const privacy = ref<PrivacyConfig>({})
  const telegram = ref<Record<string, any>>({})
  const discord = ref<Record<string, any>>({})
  const slack = ref<Record<string, any>>({})
  const whatsapp = ref<Record<string, any>>({})
  const matrix = ref<Record<string, any>>({})
  const wecom = ref<Record<string, any>>({})
  const feishu = ref<Record<string, any>>({})
  const dingtalk = ref<Record<string, any>>({})
  const weixin = ref<Record<string, any>>({})
  const platforms = ref<Record<string, any>>({})

  function applySectionValue(section: string, value: Record<string, any>) {
    switch (section) {
      case 'display': display.value = value as DisplayConfig; break
      case 'agent': agent.value = value as AgentConfig; break
      case 'memory': memory.value = value as MemoryConfig; break
      case 'session_reset': sessionReset.value = value as SessionResetConfig; break
      case 'privacy': privacy.value = value as PrivacyConfig; break
      case 'telegram': telegram.value = value; break
      case 'discord': discord.value = value; break
      case 'slack': slack.value = value; break
      case 'whatsapp': whatsapp.value = value; break
      case 'matrix': matrix.value = value; break
      case 'wecom': wecom.value = value; break
      case 'feishu': feishu.value = value; break
      case 'dingtalk': dingtalk.value = value; break
      case 'weixin': weixin.value = value; break
      case 'platforms': platforms.value = value; break
    }
  }

  async function fetchSettings() {
    loading.value = true
    try {
      const data = await configApi.fetchConfig()
      display.value = data.display || {}
      agent.value = data.agent || {}
      memory.value = data.memory || {}
      sessionReset.value = data.session_reset || {}
      privacy.value = data.privacy || {}
      telegram.value = data.telegram || {}
      discord.value = data.discord || {}
      slack.value = data.slack || {}
      whatsapp.value = data.whatsapp || {}
      matrix.value = data.matrix || {}
      wecom.value = data.wecom || {}
      feishu.value = data.feishu || {}
      dingtalk.value = data.dingtalk || {}
      weixin.value = data.weixin || {}
      platforms.value = data.platforms || {}
    } catch (err) {
      console.error('Failed to fetch settings:', err)
    } finally {
      loading.value = false
    }
  }

  async function saveSection(section: string, values: Record<string, any>) {
    saving.value = true
    try {
      const response = await configApi.updateConfigSection(section, values)
      applySectionValue(section, response.values || {})
      return response
    } finally {
      saving.value = false
    }
  }

  return {
    loading, saving,
    display, agent, memory, sessionReset, privacy,
    telegram, discord, slack, whatsapp, matrix, wecom, feishu, dingtalk, weixin, platforms,
    fetchSettings, saveSection,
  }
})

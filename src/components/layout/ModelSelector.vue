<script setup lang="ts">
import { computed } from 'vue'
import { NSelect } from 'naive-ui'
import { useAppStore } from '@/stores/app'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const appStore = useAppStore()

function encodeModelValue(provider: string, model: string) {
  return `${provider}::${model}`
}

function decodeModelValue(value: string) {
  const separatorIndex = value.indexOf('::')
  if (separatorIndex === -1) {
    return { provider: '', model: value }
  }
  return {
    provider: value.slice(0, separatorIndex),
    model: value.slice(separatorIndex + 2),
  }
}

const options = computed(() =>
  appStore.modelGroups.map(g => ({
    label: g.label,
    type: 'group' as const,
    key: g.provider,
    children: g.models.map(m => ({
      label: m,
      value: encodeModelValue(g.provider, m),
    })),
  })),
)

const selectedValue = computed(() =>
  appStore.selectedProvider && appStore.selectedModel
    ? encodeModelValue(appStore.selectedProvider, appStore.selectedModel)
    : null,
)

function handleChange(value: string | number | Array<string | number>) {
  if (typeof value === 'string') {
    const { provider, model } = decodeModelValue(value)
    appStore.switchModel(model, provider)
  }
}
</script>

<template>
  <div class="model-selector">
    <div class="model-label">{{ t('models.title') }}</div>
    <NSelect
      :value="selectedValue"
      :options="options"
      size="small"
      @update:value="handleChange"
    />
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.model-selector {
  padding: 0 12px;
  margin-bottom: 8px;
}

.model-label {
  font-size: 11px;
  font-weight: 600;
  color: $text-muted;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  margin-bottom: 6px;
}
</style>

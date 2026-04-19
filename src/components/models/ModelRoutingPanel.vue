<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NButton, NCard, NSelect, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  fetchModelRouting,
  updateModelRouting,
  type ModelRoutingResponse,
  type ReasoningEffort,
} from '@/api/system'
import { useModelsStore } from '@/stores/models'
import { useAppStore } from '@/stores/app'

const { t } = useI18n()
const message = useMessage()
const modelsStore = useModelsStore()
const appStore = useAppStore()

const loading = ref(false)
const saving = ref(false)

const primaryProvider = ref('')
const primaryModel = ref('')
const fallbackProvider = ref('')
const fallbackModel = ref('')
const primaryProviderLabel = ref('')
const fallbackProviderLabel = ref('')
const reasoningEffort = ref<ReasoningEffort>('')

const providerOptions = computed(() => {
  const labelCounts = modelsStore.providers.reduce((acc, group) => {
    acc.set(group.label, (acc.get(group.label) || 0) + 1)
    return acc
  }, new Map<string, number>())

  const options = modelsStore.providers.map(group => ({
    label: (labelCounts.get(group.label) || 0) > 1
      ? `${group.label} (${group.provider})`
      : group.label,
    value: group.provider,
  }))

  const ensureOption = (provider: string, label: string) => {
    if (!provider || options.some(option => option.value === provider)) {
      return
    }
    options.unshift({
      label: label || provider,
      value: provider,
    })
  }

  ensureOption(primaryProvider.value, primaryProviderLabel.value)
  ensureOption(fallbackProvider.value, fallbackProviderLabel.value)

  return options
})

function getModelsForProvider(provider: string) {
  const group = modelsStore.providers.find(item => item.provider === provider)
  return group?.models || []
}

const primaryModelOptions = computed(() =>
  getModelsForProvider(primaryProvider.value).map(model => ({
    label: model,
    value: model,
  })),
)

const fallbackModelOptions = computed(() =>
  getModelsForProvider(fallbackProvider.value).map(model => ({
    label: model,
    value: model,
  })),
)

const reasoningEffortOptions = computed(() => ([
  { label: t('models.reasoningEffortDefault'), value: '' },
  { label: t('models.reasoningEffortNone'), value: 'none' },
  { label: t('models.reasoningEffortMinimal'), value: 'minimal' },
  { label: t('models.reasoningEffortLow'), value: 'low' },
  { label: t('models.reasoningEffortMedium'), value: 'medium' },
  { label: t('models.reasoningEffortHigh'), value: 'high' },
  { label: t('models.reasoningEffortXHigh'), value: 'xhigh' },
]))

function applyRouting(data: ModelRoutingResponse) {
  primaryProvider.value = data.primary.provider || ''
  primaryModel.value = data.primary.model || ''
  fallbackProvider.value = data.fallback.provider || ''
  fallbackModel.value = data.fallback.model || ''
  primaryProviderLabel.value = data.primary.provider_label || ''
  fallbackProviderLabel.value = data.fallback.provider_label || ''
  reasoningEffort.value = data.reasoning_effort || ''

  syncModelSelection('primary', primaryProvider.value)
  syncModelSelection('fallback', fallbackProvider.value)
}

function handlePrimaryProviderChange(value: string | null) {
  primaryProvider.value = String(value || '')
  syncModelSelection('primary', primaryProvider.value)
}

function handlePrimaryModelChange(value: string | null) {
  primaryModel.value = String(value || '')
}

function handleFallbackProviderChange(value: string | null) {
  fallbackProvider.value = String(value || '')
  if (!fallbackProvider.value) {
    fallbackModel.value = ''
    return
  }
  syncModelSelection('fallback', fallbackProvider.value)
}

function handleFallbackModelChange(value: string | null) {
  fallbackModel.value = String(value || '')
}

function handleReasoningEffortChange(value: string | null) {
  reasoningEffort.value = (value || '') as ReasoningEffort
}

function syncModelSelection(kind: 'primary' | 'fallback', provider: string) {
  const models = getModelsForProvider(provider)
  const current = kind === 'primary' ? primaryModel : fallbackModel
  if (!models.includes(current.value)) {
    current.value = models[0] || ''
  }
}

async function loadRouting() {
  loading.value = true
  try {
    if (modelsStore.providers.length === 0) {
      await modelsStore.fetchProviders()
    }
    applyRouting(await fetchModelRouting())
  } catch (err: any) {
    message.error(err.message)
  } finally {
    loading.value = false
  }
}

async function handleSave() {
  if (!primaryProvider.value || !primaryModel.value) {
    message.warning(t('models.primaryRequired'))
    return
  }

  saving.value = true
  try {
    const primaryGroup = modelsStore.providers.find(item => item.provider === primaryProvider.value)
    const fallbackGroup = modelsStore.providers.find(item => item.provider === fallbackProvider.value)

    const savedRouting = await updateModelRouting({
      primary: {
        provider: primaryProvider.value,
        model: primaryModel.value,
        base_url: primaryGroup?.base_url || '',
      },
      fallback: fallbackProvider.value && fallbackModel.value
        ? {
          provider: fallbackProvider.value,
          model: fallbackModel.value,
          base_url: fallbackGroup?.base_url || '',
        }
        : { provider: '', model: '', base_url: '' },
      reasoning_effort: reasoningEffort.value,
    })

    await Promise.all([
      modelsStore.fetchProviders(),
      appStore.loadModels(),
    ])
    applyRouting(savedRouting)
    message.success(t('models.routingSavedEffectiveNextRequest'))
  } catch (err: any) {
    message.error(err.message)
  } finally {
    saving.value = false
  }
}

onMounted(loadRouting)
</script>

<template>
  <NCard class="routing-card" :title="t('models.routingTitle')">
    <div class="routing-grid">
      <div class="routing-block">
        <div class="routing-label">{{ t('models.primaryModel') }}</div>
        <NSelect
          :value="primaryProvider"
          :options="providerOptions"
          :loading="loading"
          :placeholder="t('models.chooseProvider')"
          @update:value="handlePrimaryProviderChange"
        />
        <NSelect
          :value="primaryModel"
          :options="primaryModelOptions"
          :loading="loading"
          :placeholder="t('models.selectModel')"
          @update:value="handlePrimaryModelChange"
        />
      </div>

      <div class="routing-block">
        <div class="routing-label">{{ t('models.fallbackModel') }}</div>
        <NSelect
          clearable
          :value="fallbackProvider"
          :options="providerOptions"
          :loading="loading"
          :placeholder="t('models.chooseProvider')"
          @update:value="handleFallbackProviderChange"
        />
        <NSelect
          clearable
          :value="fallbackModel"
          :options="fallbackModelOptions"
          :loading="loading"
          :placeholder="t('models.selectModel')"
          @update:value="handleFallbackModelChange"
        />
      </div>

      <div class="routing-block routing-block--wide">
        <div class="routing-label">{{ t('models.reasoningEffort') }}</div>
        <NSelect
          :value="reasoningEffort"
          :options="reasoningEffortOptions"
          :loading="loading"
          :placeholder="t('models.selectReasoningEffort')"
          @update:value="handleReasoningEffortChange"
        />
        <div class="routing-hint">{{ t('models.reasoningEffortHint') }}</div>
      </div>
    </div>

    <template #footer>
      <div class="routing-footer">
        <NButton :loading="loading" @click="loadRouting">{{ t('models.refreshRouting') }}</NButton>
        <NButton type="primary" :loading="saving" @click="handleSave">{{ t('common.save') }}</NButton>
      </div>
    </template>
  </NCard>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.routing-card {
  margin: 20px 20px 0;
}

.routing-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.routing-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.routing-block--wide {
  grid-column: 1 / -1;
}

.routing-label {
  font-size: 13px;
  font-weight: 600;
  color: $text-primary;
}

.routing-hint {
  font-size: 12px;
  line-height: 1.5;
  color: $text-secondary;
}

.routing-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 900px) {
  .routing-grid {
    grid-template-columns: 1fr;
  }
}
</style>

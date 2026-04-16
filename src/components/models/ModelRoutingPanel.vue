<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NButton, NCard, NSelect, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { fetchModelRouting, updateModelRouting } from '@/api/system'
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

const providerOptions = computed(() =>
  modelsStore.providers.map(group => ({
    label: group.label,
    value: group.provider,
  })),
)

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
    const data = await fetchModelRouting()
    primaryProvider.value = data.primary.provider || ''
    primaryModel.value = data.primary.model || ''
    fallbackProvider.value = data.fallback.provider || ''
    fallbackModel.value = data.fallback.model || ''

    syncModelSelection('primary', primaryProvider.value)
    syncModelSelection('fallback', fallbackProvider.value)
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

    await updateModelRouting({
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
    })

    await Promise.all([
      modelsStore.fetchProviders(),
      appStore.loadModels(),
    ])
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

.routing-label {
  font-size: 13px;
  font-weight: 600;
  color: $text-primary;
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

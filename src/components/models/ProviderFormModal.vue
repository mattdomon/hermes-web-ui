<script setup lang="ts">
import { ref, watch, onMounted } from 'vue'
import { NModal, NForm, NFormItem, NInput, NButton, NSelect, useMessage, NAutoComplete, NCheckbox } from 'naive-ui'
import { useModelsStore } from '@/stores/models'
import { PROVIDER_PRESETS } from '@/shared/providers'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const props = withDefaults(defineProps<{
  mode?: 'create' | 'edit'
  providerKey?: string
}>(), {
  mode: 'create',
  providerKey: '',
})

const emit = defineEmits<{
  close: []
  saved: []
}>()

const modelsStore = useModelsStore()
const message = useMessage()

const showModal = ref(true)
const loading = ref(false)
const fetchingModels = ref(false)
const testingConnection = ref(false)
const initializing = ref(false)

const providerType = ref<'preset' | 'custom'>('preset')
const selectedPreset = ref<string | null>(null)
const formData = ref({
  name: '',
  base_url: '',
  api_key: '',
  model: '',
})
const setAsPrimaryModel = ref(false)

const modelOptions = ref<Array<{ label: string; value: string }>>([])

const PRESET_PROVIDERS = PROVIDER_PRESETS as any[]
const isEditMode = props.mode === 'edit'

function normalizeBaseUrl(url: string): string {
  const trimmed = String(url || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  if (
    /(^https?:\/\/)?generativelanguage\.googleapis\.com/i.test(trimmed)
    || /(^https?:\/\/)?aistudio\.google\.com/i.test(trimmed)
    || /(^https?:\/\/)?makersuite\.google\.com/i.test(trimmed)
  ) {
    return 'https://generativelanguage.googleapis.com/v1beta/openai'
  }
  return trimmed
}

function autoGenerateName(url: string): string {
  const clean = url.replace(/^https?:\/\//, '').replace(/\/v1\/?$/, '')
  const host = clean.split('/')[0]
  if (host.includes('localhost') || host.includes('127.0.0.1')) {
    return t('models.local', { host })
  }
  return host.charAt(0).toUpperCase() + host.slice(1)
}

watch(selectedPreset, (val) => {
  formData.value.model = ''
  if (val) {
    const preset = PRESET_PROVIDERS.find(p => p.value === val)
    if (preset) {
      formData.value.name = preset.label
      formData.value.base_url = normalizeBaseUrl(preset.base_url)
      modelOptions.value = preset.models.map((m: string) => ({ label: m, value: m }))
      if (preset.models.length > 0) {
        formData.value.model = preset.models[0]
      }
    }
  }
})

watch(() => formData.value.base_url, (url) => {
  if (providerType.value === 'custom' && !isEditMode && url.trim() && !formData.value.name.trim()) {
    formData.value.name = autoGenerateName(url.trim())
  }
  const normalized = normalizeBaseUrl(url)
  if (normalized && normalized !== url) {
    formData.value.base_url = normalized
  }
})

watch(providerType, () => {
  if (isEditMode) return
  modelOptions.value = []
  formData.value = { name: '', base_url: '', api_key: '', model: '' }
  selectedPreset.value = null
})

onMounted(async () => {
  if (!isEditMode || !props.providerKey) return

  initializing.value = true
  try {
    const provider = await modelsStore.getProviderConfig(props.providerKey)
    formData.value = {
      name: provider.name,
      base_url: normalizeBaseUrl(provider.base_url),
      api_key: provider.api_key,
      model: provider.model,
    }
    modelOptions.value = provider.models.map(m => ({ label: m, value: m }))
  } catch (e: any) {
    message.error(e.message)
    handleClose()
  } finally {
    initializing.value = false
  }
})

async function fetchModels() {
  const base_url = normalizeBaseUrl(formData.value.base_url)
  if (!base_url.trim()) {
    message.warning(t('models.enterBaseUrl'))
    return
  }

  fetchingModels.value = true
  try {
    formData.value.base_url = base_url
    const result = await modelsStore.testProviderDraft({
      base_url,
      api_key: formData.value.api_key.trim(),
      model: formData.value.model || undefined,
      models: modelOptions.value.map(option => option.value),
    })
    modelOptions.value = result.models.map(m => ({ label: m, value: m }))
    if (modelOptions.value.length > 0 && !formData.value.model) {
      formData.value.model = modelOptions.value[0].value
    }
    message.success(t('models.foundModels', { count: modelOptions.value.length }))
  } catch (e: any) {
    message.error(t('models.fetchFailed') + ': ' + e.message)
  } finally {
    fetchingModels.value = false
  }
}

async function testConnection() {
  if (!formData.value.base_url.trim()) {
    message.warning(t('models.enterBaseUrl'))
    return
  }
  if (!formData.value.api_key.trim()) {
    message.warning(t('models.apiKeyRequired'))
    return
  }

  testingConnection.value = true
  try {
    const result = await modelsStore.testProviderDraft({
      base_url: normalizeBaseUrl(formData.value.base_url),
      api_key: formData.value.api_key.trim(),
      model: formData.value.model || undefined,
      models: modelOptions.value.map(option => option.value),
    })
    modelOptions.value = result.models.map(m => ({ label: m, value: m }))
    if (result.models.length > 0 && (!formData.value.model || !result.models.includes(formData.value.model))) {
      formData.value.model = result.models[0]
    }
    message.success(t('models.connectionSucceeded', { count: result.count }))
  } catch (e: any) {
    message.error(t('models.connectionFailed') + ': ' + e.message)
  } finally {
    testingConnection.value = false
  }
}

async function handleSave() {
  if (!isEditMode && providerType.value === 'preset' && !selectedPreset.value) {
    message.warning(t('models.selectProviderRequired'))
    return
  }
  if (!formData.value.base_url.trim()) {
    message.warning(t('models.baseUrlRequired'))
    return
  }
  if (!formData.value.name.trim()) {
    message.warning(t('models.nameRequired'))
    return
  }
  if (!formData.value.api_key.trim()) {
    message.warning(t('models.apiKeyRequired'))
    return
  }
  if (!formData.value.model) {
    message.warning(t('models.modelRequired'))
    return
  }

  loading.value = true
  try {
    const providerKey = providerType.value === 'preset'
      ? (PRESET_PROVIDERS.find(p => p.value === selectedPreset.value)?.value || null)
      : null

    if (isEditMode && props.providerKey) {
      await modelsStore.updateProvider(props.providerKey, {
        name: formData.value.name.trim(),
        base_url: normalizeBaseUrl(formData.value.base_url),
        api_key: formData.value.api_key.trim(),
        model: formData.value.model,
      })
      message.success(t('models.providerUpdated'))
    } else {
      const result = await modelsStore.addProvider({
        name: formData.value.name.trim(),
        base_url: normalizeBaseUrl(formData.value.base_url),
        api_key: formData.value.api_key.trim(),
        model: formData.value.model,
        providerKey,
      })
      if (setAsPrimaryModel.value) {
        await modelsStore.setDefaultModel(formData.value.model, result.provider)
      }
      message.success(t('models.providerAdded'))
    }
    emit('saved')
  } catch (e: any) {
    message.error(e.message)
  } finally {
    loading.value = false
  }
}

function handleClose() {
  showModal.value = false
  setTimeout(() => emit('close'), 200)
}
</script>

<template>
  <NModal
    v-model:show="showModal"
    preset="card"
    :title="isEditMode ? t('models.editProvider') : t('models.addProvider')"
    :style="{ width: 'min(520px, calc(100vw - 32px))' }"
    :mask-closable="!loading"
    @after-leave="emit('close')"
  >
    <NForm v-if="!initializing" label-placement="top">
      <NFormItem v-if="!isEditMode" :label="t('models.providerType')">
        <div style="display: flex; gap: 12px">
          <NButton
            :type="providerType === 'preset' ? 'primary' : 'default'"
            size="small"
            @click="providerType = 'preset'"
          >
            {{ t('models.preset') }}
          </NButton>
          <NButton
            :type="providerType === 'custom' ? 'primary' : 'default'"
            size="small"
            @click="providerType = 'custom'"
          >
            {{ t('models.custom') }}
          </NButton>
        </div>
      </NFormItem>

      <NFormItem v-if="providerType === 'preset'" :label="t('models.selectProvider')" required>
        <NSelect
          v-model:value="selectedPreset"
          :options="PRESET_PROVIDERS"
          :placeholder="t('models.chooseProvider')"
          filterable
        />
      </NFormItem>

      <NFormItem :label="t('models.name')" required>
        <NInput
          v-model:value="formData.name"
          :placeholder="!isEditMode && providerType === 'custom' ? t('models.autoGeneratedName') : undefined"
        />
      </NFormItem>

      <NFormItem :label="t('models.baseUrl')" required>
        <NInput
          v-model:value="formData.base_url"
          :placeholder="t('models.baseUrlPlaceholder')"
          :disabled="!isEditMode && providerType === 'preset'"
        />
      </NFormItem>

      <NFormItem :label="t('models.apiKey')" required>
        <NInput
          v-model:value="formData.api_key"
          type="password"
          show-password-on="click"
          :placeholder="t('models.apiKeyPlaceholder')"
        />
      </NFormItem>

      <NFormItem :label="t('models.defaultModel')" required>
        <div style="display: flex; gap: 8px; width: 100%; align-items: flex-start">
          <NAutoComplete
            v-model:value="formData.model"
            :options="modelOptions"
            :placeholder="t('models.modelInputPlaceholder')"
            clearable
            style="flex: 1"
          />
          <NButton
            v-if="isEditMode || providerType === 'custom' || (providerType === 'preset' && modelOptions.length === 0)"
            :loading="fetchingModels"
            @click="fetchModels"
          >
            {{ t('common.fetch') }}
          </NButton>
        </div>
      </NFormItem>

      <NFormItem v-if="!isEditMode">
        <NCheckbox v-model:checked="setAsPrimaryModel">
          {{ t('models.setAsPrimaryAfterSave') }}
        </NCheckbox>
      </NFormItem>
    </NForm>
    <div v-else>{{ t('common.loading') }}</div>

    <template #footer>
      <div class="modal-footer">
        <NButton :loading="testingConnection" @click="testConnection">
          {{ t('models.testConnection') }}
        </NButton>
        <NButton @click="handleClose">{{ t('common.cancel') }}</NButton>
        <NButton type="primary" :loading="loading" @click="handleSave">
          {{ isEditMode ? t('common.save') : t('common.add') }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped lang="scss">
.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>

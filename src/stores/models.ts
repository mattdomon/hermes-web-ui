import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import * as systemApi from '@/api/system'
import type { AvailableModelGroup, CustomProvider, ProviderConfig, ProviderTestResponse } from '@/api/system'
import { useAppStore } from './app'

export const useModelsStore = defineStore('models', () => {
  const providers = ref<AvailableModelGroup[]>([])
  const defaultModel = ref('')
  const loading = ref(false)

  const customProviders = computed(() =>
    providers.value.filter(g => g.provider.startsWith('custom:')),
  )

  const builtinProviders = computed(() =>
    providers.value.filter(g => !g.provider.startsWith('custom:')),
  )

  const allModels = computed(() =>
    providers.value.flatMap(g =>
      g.models.map(m => ({
        id: m,
        provider: g.provider,
        label: g.label,
        base_url: g.base_url,
        isDefault: m === defaultModel.value,
      })),
    ),
  )

  async function fetchProviders() {
    loading.value = true
    try {
      const res = await systemApi.fetchAvailableModels()
      providers.value = res.groups
      defaultModel.value = res.default
    } catch (err) {
      console.error('Failed to fetch providers:', err)
    } finally {
      loading.value = false
    }
  }

  async function setDefaultModel(modelId: string, provider: string) {
    const saved = await systemApi.updateDefaultModel({ default: modelId, provider })
    defaultModel.value = saved.default
    const appStore = useAppStore()
    await Promise.all([
      fetchProviders(),
      appStore.loadModels(),
    ])
  }

  async function addProvider(data: CustomProvider) {
    const result = await systemApi.addCustomProvider(data)
    const appStore = useAppStore()
    await Promise.all([
      fetchProviders(),
      appStore.loadModels(),
    ])
    return result
  }

  async function removeProvider(name: string) {
    await systemApi.removeCustomProvider(name)
    const appStore = useAppStore()
    await Promise.all([
      fetchProviders(),
      appStore.loadModels(),
    ])
  }

  async function getProviderConfig(name: string): Promise<ProviderConfig> {
    return systemApi.fetchProviderConfig(name)
  }

  async function updateProvider(name: string, data: {
    name: string
    base_url: string
    api_key: string
    model: string
  }) {
    await systemApi.updateProviderConfig(name, data)
    const appStore = useAppStore()
    await Promise.all([
      fetchProviders(),
      appStore.loadModels(),
    ])
  }

  async function testProvider(name: string): Promise<ProviderTestResponse> {
    return systemApi.testStoredProvider(name)
  }

  async function testProviderDraft(data: {
    base_url: string
    api_key: string
    model?: string
    models?: string[]
  }): Promise<ProviderTestResponse> {
    return systemApi.testProviderConfig(data)
  }

  return {
    providers,
    defaultModel,
    loading,
    customProviders,
    builtinProviders,
    allModels,
    fetchProviders,
    setDefaultModel,
    addProvider,
    removeProvider,
    getProviderConfig,
    updateProvider,
    testProvider,
    testProviderDraft,
  }
})

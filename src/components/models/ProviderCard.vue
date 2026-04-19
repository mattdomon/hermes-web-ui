<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, useMessage, useDialog } from 'naive-ui'
import type { AvailableModelGroup } from '@/api/system'
import { useModelsStore } from '@/stores/models'
import { useI18n } from 'vue-i18n'
import ProviderFormModal from './ProviderFormModal.vue'

const props = defineProps<{ provider: AvailableModelGroup }>()

const { t } = useI18n()
const modelsStore = useModelsStore()
const message = useMessage()
const dialog = useDialog()
const showEditModal = ref(false)
const testing = ref(false)

const isCustom = computed(() => props.provider.provider.startsWith('custom:'))
const displayName = computed(() => props.provider.label)

async function handleDelete() {
  dialog.warning({
    title: t('models.deleteProvider'),
    content: t('models.deleteConfirm', { name: displayName.value }),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    onPositiveClick: async () => {
      try {
        await modelsStore.removeProvider(props.provider.provider)
        message.success(t('models.providerDeleted'))
      } catch (e: any) {
        message.error(e.message)
      }
    },
  })
}

async function handleTest() {
  testing.value = true
  try {
    const result = await modelsStore.testProvider(props.provider.provider)
    message.success(t('models.connectionSucceeded', { count: result.count }))
  } catch (e: any) {
    message.error(t('models.connectionFailed') + ': ' + e.message)
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <div class="provider-card">
    <div class="card-header">
      <div class="header-copy">
        <h3 class="provider-name">{{ displayName }}</h3>
        <div class="provider-id mono">{{ provider.provider }}</div>
      </div>
      <span class="type-badge" :class="isCustom ? 'custom' : 'builtin'">
        {{ isCustom ? t('models.customType') : t('models.builtIn') }}
      </span>
    </div>

    <div class="card-body">
      <div class="info-row">
        <span class="info-label">{{ t('models.baseUrl') }}</span>
        <code class="info-value mono">{{ provider.base_url }}</code>
      </div>
    </div>

    <div class="card-actions">
      <NButton size="tiny" quaternary :loading="testing" @click="handleTest">{{ t('models.testConnection') }}</NButton>
      <NButton size="tiny" quaternary @click="showEditModal = true">{{ t('common.edit') }}</NButton>
      <NButton size="tiny" quaternary type="error" @click="handleDelete">{{ t('common.delete') }}</NButton>
    </div>

    <ProviderFormModal
      v-if="showEditModal"
      mode="edit"
      :provider-key="provider.provider"
      @close="showEditModal = false"
      @saved="showEditModal = false"
    />
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.provider-card {
  background-color: $bg-card;
  border: 1px solid $border-color;
  border-radius: $radius-md;
  padding: 16px;
  transition: border-color $transition-fast;

  &:hover {
    border-color: rgba($accent-primary, 0.3);
  }
}

.card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 12px;
  gap: 12px;
}

.header-copy {
  min-width: 0;
}

.provider-name {
  font-size: 15px;
  font-weight: 600;
  color: $text-primary;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.provider-id {
  margin-top: 4px;
  font-size: 12px;
  color: $text-muted;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.type-badge {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 10px;
  font-weight: 500;

  &.builtin {
    background: rgba($accent-primary, 0.12);
    color: $accent-primary;
  }

  &.custom {
    background: rgba($success, 0.12);
    color: $success;
  }
}

.card-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 14px;
}

.info-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.info-label {
  font-size: 12px;
  color: $text-muted;
}

.info-value {
  font-size: 12px;
  color: $text-secondary;
}

.mono {
  font-family: $font-code;
  font-size: 12px;
}

.card-actions {
  display: flex;
  gap: 8px;
  border-top: 1px solid $border-light;
  padding-top: 10px;
}
</style>

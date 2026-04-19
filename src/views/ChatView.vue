<script setup lang="ts">
import { onMounted, watch } from 'vue'
import ChatPanel from '@/components/chat/ChatPanel.vue'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { useRoute } from 'vue-router'
import { fetchAgent } from '@/api/agents'

const appStore = useAppStore()
const chatStore = useChatStore()
const route = useRoute()

async function syncAgentRoute() {
  const agentId = route.name === 'agent-chat' ? String(route.params.id || '') : ''
  if (!agentId) {
    chatStore.clearRouteAgent()
    return
  }

  try {
    const agent = await fetchAgent(agentId)
    await chatStore.bindRouteAgent(agent)
  } catch (err) {
    console.error('Failed to bind agent chat route:', err)
    chatStore.clearRouteAgent()
  }
}

onMounted(async () => {
  appStore.loadModels()
  await chatStore.loadSessions()
  await syncAgentRoute()
})

watch(() => route.fullPath, async () => {
  await syncAgentRoute()
})
</script>

<template>
  <div class="chat-view">
    <ChatPanel />
  </div>
</template>

<style scoped lang="scss">
.chat-view {
  height: calc(100 * var(--vh));
  display: flex;
  flex-direction: column;
}
</style>

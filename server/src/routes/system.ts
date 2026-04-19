import Router from '@koa/router'
import { config } from '../config'
import { startGateway, startGatewayBackground } from '../services/hermes-cli'

async function gatewayHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${config.upstream.replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(5000),
    })
    return res.ok
  } catch {
    return false
  }
}

async function waitForGateway(timeoutMs: number = 15000, intervalMs: number = 1000): Promise<boolean> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await gatewayHealthy()) {
      return true
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  return false
}

export const systemRoutes = new Router()

systemRoutes.post('/api/system/gateway/start', async (ctx) => {
  if (await gatewayHealthy()) {
    ctx.body = {
      success: true,
      alreadyRunning: true,
      mode: 'already-running',
    }
    return
  }

  let serviceOutput = ''
  try {
    serviceOutput = await startGateway()
  } catch (err: any) {
    serviceOutput = err?.message || String(err)
  }

  if (await waitForGateway(10000)) {
    ctx.body = {
      success: true,
      alreadyRunning: false,
      mode: 'service',
      output: serviceOutput,
    }
    return
  }

  let pid: number | null = null
  try {
    pid = await startGatewayBackground()
  } catch (err: any) {
    const fallbackError = err?.message || String(err)
    ctx.status = 500
    ctx.body = {
      error: `Failed to start Hermes gateway: ${fallbackError}`,
      output: serviceOutput,
    }
    return
  }

  if (await waitForGateway(15000)) {
    ctx.body = {
      success: true,
      alreadyRunning: false,
      mode: 'background',
      pid,
      output: serviceOutput,
    }
    return
  }

  ctx.status = 500
  ctx.body = {
    error: 'Failed to start Hermes gateway',
    output: serviceOutput,
    pid,
  }
})

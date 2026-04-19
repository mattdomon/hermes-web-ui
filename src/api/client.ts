import router from '@/router'

const DEFAULT_BASE_URL = ''
const API_KEY_STORAGE_KEY = 'hermes_api_key'
const LAST_API_KEY_STORAGE_KEY = 'hermes_last_api_key'

function getBaseUrl(): string {
  return localStorage.getItem('hermes_server_url') || DEFAULT_BASE_URL
}

export function getApiKey(): string {
  return localStorage.getItem(API_KEY_STORAGE_KEY) || ''
}

export function getLastApiKey(): string {
  const remembered = localStorage.getItem(LAST_API_KEY_STORAGE_KEY) || ''
  if (remembered) {
    return remembered
  }

  const current = getApiKey()
  if (current) {
    localStorage.setItem(LAST_API_KEY_STORAGE_KEY, current)
  }
  return current
}

export function setServerUrl(url: string) {
  localStorage.setItem('hermes_server_url', url)
}

export function setApiKey(key: string) {
  localStorage.setItem(API_KEY_STORAGE_KEY, key)
  localStorage.setItem(LAST_API_KEY_STORAGE_KEY, key)
}

export function clearApiKey() {
  const current = getApiKey()
  if (current && !localStorage.getItem(LAST_API_KEY_STORAGE_KEY)) {
    localStorage.setItem(LAST_API_KEY_STORAGE_KEY, current)
  }
  localStorage.removeItem(API_KEY_STORAGE_KEY)
}

export function hasApiKey(): boolean {
  return !!getApiKey()
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const base = getBaseUrl()
  const url = `${base}${path}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...options.headers as Record<string, string>,
  }

  const apiKey = getApiKey()
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`
  }

  const res = await fetch(url, { ...options, headers })

  // Global 401 handler — clear auth and redirect to login
  if (res.status === 401) {
    clearApiKey()
    if (router.currentRoute.value.name !== 'login') {
      router.replace({ name: 'login' })
    }
    throw new Error('Unauthorized')
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    try {
      const parsed = JSON.parse(text)
      if (parsed?.error) {
        throw new Error(String(parsed.error))
      }
    } catch (parseErr) {
      if (parseErr instanceof Error && parseErr.message !== text) {
        throw parseErr
      }
    }
    throw new Error(text || res.statusText)
  }

  return res.json()
}

export function getBaseUrlValue(): string {
  return getBaseUrl()
}

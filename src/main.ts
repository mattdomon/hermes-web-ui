import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import { i18n } from './i18n'
import App from './App.vue'
import './styles/global.scss'

// Read token from URL BEFORE router initializes (hash router strips params)
const urlParams = new URLSearchParams(window.location.search)
const hashQuery = window.location.hash.split('?')[1]
const urlToken = urlParams.get('token') || (hashQuery ? new URLSearchParams(hashQuery).get('token') : null)

function stripLoginTokenFromUrl() {
  const nextUrl = new URL(window.location.href)
  nextUrl.searchParams.delete('token')

  const hash = nextUrl.hash.startsWith('#') ? nextUrl.hash.slice(1) : nextUrl.hash
  if (hash) {
    const [rawHashPath, rawHashQuery = ''] = hash.split('?')
    const hashParams = new URLSearchParams(rawHashQuery)
    hashParams.delete('token')
    const hashPath = rawHashPath || '/'
    nextUrl.hash = hashParams.toString() ? `#${hashPath}?${hashParams.toString()}` : `#${hashPath}`
  }

  window.history.replaceState({}, document.title, `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`)
}

if (urlToken) {
  ;(window as any).__LOGIN_TOKEN__ = urlToken
  stripLoginTokenFromUrl()
}

const app = createApp(App)
app.use(createPinia())
app.use(i18n)
app.use(router)
app.mount('#app')

import { reactive, ref } from 'vue'
import zhCN from '../i18n/zh-CN.js'
import enUS from '../i18n/en-US.js'

const LOCALES = { 'zh-CN': zhCN, 'en-US': enUS }

function initialLocale() {
  const saved = localStorage.getItem('pickdone-web-locale')
  if (saved === 'zh-CN' || saved === 'en-US') return saved
  return typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '') ? 'zh-CN' : 'en-US'
}

function initialTheme() {
  const saved = localStorage.getItem('pickdone-web-theme')
  if (saved === 'dark' || saved === 'light') return saved
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark'
  return 'light'
}

function applyTheme(next) {
  document.documentElement.dataset.theme = next
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', next === 'dark' ? '#12151a' : '#f6f8fa')
}

export function useWebPreferences() {
  const locale = ref(initialLocale())
  const t = reactive({ ...LOCALES[locale.value] })
  document.documentElement.lang = locale.value

  function toggleLocale() {
    locale.value = locale.value === 'zh-CN' ? 'en-US' : 'zh-CN'
    Object.assign(t, LOCALES[locale.value])
    localStorage.setItem('pickdone-web-locale', locale.value)
    document.documentElement.lang = locale.value
  }

  const theme = ref(initialTheme())
  applyTheme(theme.value)

  function toggleTheme() {
    theme.value = theme.value === 'dark' ? 'light' : 'dark'
    applyTheme(theme.value)
    localStorage.setItem('pickdone-web-theme', theme.value)
  }

  return { locale, t, toggleLocale, theme, toggleTheme }
}

import { computed, ref } from 'vue'
import zhCN from '../i18n/zh-CN.js'
import enUS from '../i18n/en-US.js'

/**
 * Shared mobile locale + theme preference composable.
 * Persists [data-theme="dark"|"light"] and <meta name="theme-color"> aligned to design-tokens.css.
 */
export function usePreferences () {
  const locale = ref(localStorage.getItem('pickdone.locale') || 'zh-CN')
  const copy = computed(() => (locale.value === 'en-US' ? enUS : zhCN))

  function setLocale (next) {
    locale.value = next === 'en-US' ? 'en-US' : 'zh-CN'
    try { localStorage.setItem('pickdone.locale', locale.value) } catch { /* ignore */ }
    document.documentElement.setAttribute('lang', locale.value)
  }

  const savedThemePref = localStorage.getItem('pickdone.theme')
  const themeMode = ref(savedThemePref === 'dark' || savedThemePref === 'light' ? savedThemePref : 'system')
  const systemTheme = ref(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  const effectiveTheme = computed(() => (themeMode.value === 'system' ? systemTheme.value : themeMode.value))

  function syncDocumentTheme () {
    if (themeMode.value === 'dark' || themeMode.value === 'light') {
      document.documentElement.setAttribute('data-theme', themeMode.value)
    } else {
      document.documentElement.removeAttribute('data-theme')
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]')
    if (metaTheme) metaTheme.setAttribute('content', effectiveTheme.value === 'dark' ? '#12151a' : '#f6f8fa')
  }

  function setThemeMode (mode) {
    themeMode.value = mode === 'dark' || mode === 'light' ? mode : 'system'
    try {
      if (themeMode.value === 'system') localStorage.removeItem('pickdone.theme')
      else localStorage.setItem('pickdone.theme', themeMode.value)
    } catch { /* ignore */ }
    syncDocumentTheme()
  }

  function toggleTheme () {
    setThemeMode(effectiveTheme.value === 'dark' ? 'light' : 'dark')
  }

  const themeMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
  const themeChanged = event => {
    systemTheme.value = event.matches ? 'dark' : 'light'
    syncDocumentTheme()
  }
  if (themeMedia) {
    try { themeMedia.addEventListener('change', themeChanged) } catch { themeMedia.addListener(themeChanged) }
  }

  function disposeThemeListener () {
    if (themeMedia) {
      try { themeMedia.removeEventListener('change', themeChanged) } catch { themeMedia.removeListener(themeChanged) }
    }
  }

  return {
    locale,
    copy,
    setLocale,
    themeMode,
    effectiveTheme,
    syncDocumentTheme,
    setThemeMode,
    toggleTheme,
    disposeThemeListener
  }
}

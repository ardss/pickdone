import { createApp } from 'vue'
import App from './App.vue'
import '../../shared/design-tokens.css'
import './style.css'

// Pre-apply persisted Dark/Light theme before first paint to prevent flash
try {
  const savedTheme = localStorage.getItem('pickdone.theme')
  if (savedTheme === 'dark' || savedTheme === 'light') {
    document.documentElement.setAttribute('data-theme', savedTheme)
  } else {
    document.documentElement.removeAttribute('data-theme')
  }
  const effectiveDark = savedTheme === 'dark' || (savedTheme !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
  const metaTheme = document.querySelector('meta[name="theme-color"]')
  if (metaTheme) metaTheme.setAttribute('content', effectiveDark ? '#12151a' : '#f6f8fa')
} catch { /* ignore storage restrictions */ }

createApp(App).mount('#app')

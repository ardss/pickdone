// Preloaded into every Vitest fork by vitest.config.mjs, before the runner links any builtin.
import { installEffectGuard, publishEffectGuard } from './effect-guard.mjs'

installEffectGuard()
publishEffectGuard()

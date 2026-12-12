import { defineConfig } from 'vitest/config'

// Strip leading #!/usr/bin/env node shebangs when tests import executable CLI scripts.
const stripShebangPlugin = {
  name: 'pickdone-strip-shebang',
  enforce: 'pre',
  transform (code) {
    if (code.startsWith('#!')) {
      return { code: code.replace(/^#![^\r\n]*/, ''), map: null }
    }
    return null
  }
}

// Unit and integration suites run on Vitest. Every test file gets a process of its own, so a
// file may patch process.env, require.cache or Module._load without leaking into the next one.
// hookTimeout is deliberately generous: beforeAll hooks load real modules (JSDOM, the SQLite
// driver) cold, and under a full parallel run that load is slow, not wrong.
// The Electron end-to-end suites live in playwright.config.mjs.
export default defineConfig({
  plugins: [stripShebangPlugin],
  test: {
    dir: './tests',
    setupFiles: ['./tests/support/setup.mjs'],
    globalSetup: ['./tests/support/global-setup.mjs'],
    pool: 'forks',
    // Four forks, not one per core. A fork is a whole Node process; on a machine whose system
    // commit is already exhausted by other apps, twelve of them stall together (main process
    // included: "Timeout calling onTaskUpdate") and whichever test is waiting on a timer fails.
    // TEST_CONCURRENCY overrides it for a quiet machine.
    maxWorkers: Number(process.env.TEST_CONCURRENCY) || 4,
    hookTimeout: 60_000,
    // Install the effect guard before anything links a builtin (see tests/support/effect-guard.mjs).
    poolOptions: { forks: { execArgv: ['--import', './tests/support/effect-guard-preload.mjs'] } },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          // the unit tier owns its effects: setup.mjs fails any test that writes to disk,
          // starts a process, listens on a socket or opens a worker thread
          env: { PICKDONE_TIER: 'unit' },
          include: ['unit/**/*.test.mjs'],
          testTimeout: 30_000
        }
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['integration/**/*.test.mjs'],
          testTimeout: 120_000,
          hookTimeout: 120_000
        }
      }
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**', 'cli/**', 'shared/**', 'server/**', 'renderer/js/**'],
      // No test mounts an SFC, so every .vue file would read as a permanent zero: a fifth of the
      // lines that no test can move, diluting every real change. Add @vitejs/plugin-vue here when
      // the first mounted-component test arrives.
      exclude: ['**/node_modules/**', '**/*.test.*', '**/*.vue'],
      reporter: ['text', 'lcov']
    }
  }
})

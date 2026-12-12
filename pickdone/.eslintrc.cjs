/** ESLint config —— SFC+Vite+TS project shape (migrated 2026-09-05):
 *  - .vue is handled by vue-eslint-parser + @typescript-eslint/parser (override); template rules from plugin:vue/vue3-essential
 *  - node-side files (src/main, cli, tests) relax require/process/console separately
 */
module.exports = {
  root: true,
  env: { es2022: true, browser: true },
  globals: {
    // Vite build-time defines (vite.config.mjs define) — injected at build, absent in plain node
    __APP_BUILD_SHA__: 'readonly',
    __APP_BUILD_CHANNEL__: 'readonly'
  },
  plugins: ['vue'],
  parser: 'vue-eslint-parser',
  parserOptions: { parser: '@typescript-eslint/parser', ecmaVersion: 2022, sourceType: 'module', extraFileExtensions: ['.vue'] },
  extends: ['eslint:recommended', 'plugin:vue/vue3-essential'],
  rules: {
    // 项目约定
    'no-console': 'off',
    'eqeqeq': ['error', 'smart'],
    'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
    'no-var': 'error',
    'object-shorthand': ['error', 'always'],
    // 防御性 try{}catch{} 是既定惯例（IPC/窗口操作大量使用），允许空 catch 但禁止空普通块
    'no-empty': ['error', { allowEmptyCatch: true }],
    // 历史事故对应：模板引用不存在的方法（no-undef 查 JS 层）；排查过的误报按文件关
    'no-undef': 'error',
    // 严格档：死代码一律 error（曾藏住「引用已删除的 action」类事故）
    'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
    'no-throw-literal': 'error',
    'no-return-assign': ['error', 'always'],
    'no-loop-func': 'error',
    'no-proto': 'error',
    'no-iterator': 'error',
    'no-template-curly-in-string': 'warn',
    'no-implicit-coercion': ['error', { allow: ['!!', '+'] }]
  },
  overrides: [
    {
      // the two root configs are Node code but sit outside every linted directory
      files: ['playwright.config.mjs', 'vitest.config.mjs'],
      env: { node: true, browser: false, es2022: true }
    },
    {
      // 弹窗显隐由父层 v-if 驱动,transition 实际不参与进入/离场动画
      files: ['renderer/js/components/FeedbackModal.vue'],
      rules: { 'vue/require-toggle-inside-transition': 'off' }
    },
    {
      // Node-side code (main process, preload, CLI, scripts, relay server, shared SDK, test suites)
      files: ['src/main/**/*.js', 'src/preload/**/*.js', 'cli/**/*.{js,mjs}', 'scripts/**/*.{js,cjs,mjs}', 'server/**/*.mjs', 'shared/**/*.mjs', 'tests/**/*.mjs', '*.cjs', '.eslintrc.cjs'],
      env: { node: true, browser: false, es2022: true },
      parserOptions: { ecmaVersion: 2022 },
      globals: {
        // Electron main-process global
        Notification: 'readonly',
        // Node 22 global WebSocket (CDP/debug scripts)
        WebSocket: 'readonly'
      }
    },
    {
      // Browser-context callbacks inside Playwright-driven capture scripts run in the page,
      // not in Node
      files: ['scripts/visual-smoke-capture.mjs'],
      env: { browser: true }
    },
    {
      // JSDOM / DOM-shim unit tests install window/document/localStorage/KeyboardEvent at runtime
      files: [
        'tests/unit/components/unit-a11y-dialog.test.mjs',
        'tests/unit/components/components.core-2.test.mjs',
        'tests/unit/renderer/todoPendingUpserts.test.mjs'
      ],
      env: { browser: true }
    },
    {
      // ANTI-BLOAT GUARDRAILS (unit + integration test tiers): prevent regressions back to
      // retired runners/subpaths or blind waitForTimeout calls.
      files: ['tests/**/*.mjs'],
      rules: {
        'no-loop-func': 'off',
        'no-constant-condition': 'off',
        'no-return-assign': 'off',
        'no-restricted-syntax': ['error',
          {
            selector: "ImportDeclaration[source.value='node:test']",
            message: 'node:test is retired — import { test, describe, expect } from "vitest"'
          },
          {
            selector: "ImportDeclaration[source.value='#contracts']",
            message: '#contracts subpath is retired — test behavior directly or import from tests/support/'
          },
          {
            selector: "CallExpression[callee.property.name='waitForTimeout']",
            message: 'waitForTimeout() is banned — wait on observable state (expect.poll / locator.waitFor)'
          }
        ]
      }
    },
    {
      // Playwright Electron E2E specs: page.evaluate callbacks execute in the browser context,
      // and the E2E suite strictly bans fixed sleeps and hand-rolled CDP WebSocket loops.
      files: ['tests/e2e/**/*.mjs'],
      env: { node: true, browser: true, es2022: true },
      rules: {
        'no-restricted-syntax': ['error',
          {
            selector: "ImportDeclaration[source.value='node:test']",
            message: 'node:test is retired — import { test, expect } from "@playwright/test"'
          },
          {
            selector: "ImportDeclaration[source.value='#contracts']",
            message: '#contracts subpath is retired'
          },
          {
            selector: "CallExpression[callee.name='sleep']",
            message: 'fixed sleep() is banned in E2E — wait on UI state with expect.poll() or locator.waitFor()'
          },
          {
            selector: "CallExpression[callee.property.name='waitForTimeout']",
            message: 'page.waitForTimeout() is banned in E2E — wait on UI state with expect.poll() or locator.waitFor()'
          },
          {
            selector: "NewExpression[callee.name='WebSocket']",
            message: 'hand-rolled CDP WebSockets are retired — drive Electron through Playwright fixtures'
          }
        ]
      }
    },
    {
      // VS Code 扩展宿主是 CommonJS + Node globals（vscode 注入 require/module）
      files: ['vscode-extension/**/*.js'],
      parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
      env: { node: true }
    },
    {
      // CLI/主进程里确有 CJS 写法的文件按需在此放宽
      files: ['cli/lib.js'],
      parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
      env: { node: true }
    }
  ],
  ignorePatterns: ['node_modules/', 'vendor/', 'assets/vendor-lib/', 'cli/dayjs-plugin-isoWeek.js', 'browser-dev/', 'dist/', 'renderer-dist/', '**/README.md']
}

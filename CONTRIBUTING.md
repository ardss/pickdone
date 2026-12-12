# Contributing

Thanks for your interest in PickDone! A local-first todos · schedule · pomodoro focus desktop app (Electron + Vue 3 + SQLite).

## Development setup

Requirements: Node.js ≥ 22, Windows 10/11 (macOS/Linux unverified).

> The clone contains the app inside a `pickdone/` subdirectory — all commands below run from there.

```bash
git clone https://github.com/ardss/pickdone.git
cd pickdone/pickdone
npm install            # also wires the git hooks (prepare script)
npm start              # builds the renderer on first run, then launches Electron with an isolated data dir
```

`npm start` / `npm run dev` never touch your real data (`%APPDATA%/pickdone`); use `npm run start:real` for that.

See the [README](README.md) for a full tour, and https://pickdone.app for the live docs.

## Before you submit

```bash
npm test              # Vitest unit + integration suites
npm run test:e2e      # Playwright Electron desktop journeys (isolated instances)
npm run ci            # the one full gate: build, static checks, all suites, desktop E2E
```

CI runs `npm run ci` (lint, typecheck, unit + integration, Playwright desktop E2E, packaging whitelist drift, …). Running a single test file: `npx vitest run tests/unit/<file>.test.mjs` from `pickdone/`.

## Guidelines

- **Code style**: ESLint (`npm run lint`), enforced by the pre-commit hook (auto-wired by `npm install` via the `prepare` script). Fixed `sleep()` waits are banned in tests (ESLint guardrail) — wait on state (`expect.poll`, `locator.waitFor`).
- **Tests**: new features need tests; bug fixes need a regression test. Unit and integration suites live in `tests/unit/` and `tests/integration/` (Vitest) — the tier is decided by effects: a `tests/unit` test may not write to the disk, start a process, listen on a socket or open a worker thread (enforced at runtime with `EffectViolation`); a test that needs any of those belongs in `tests/integration/`; desktop user journeys live in `tests/e2e/` (Playwright Electron, one isolated temp-profile instance per test)
- **i18n**: all user-facing copy goes through `$t()` locale packs; zh-CN and en-US must stay in sync (enforced by the i18n gate inside `npm run ci`); zh-CN values are the baseline
- **Data safety**: SQLite is the single source of truth; schema changes require idempotent migrations verified against an old database; never touch data files from the renderer process
- **Visuals/interaction**: keep existing layout and interaction conventions; styles must use the design tokens in `assets/css/base.css` (colors/radii/spacing/motion durations)
- **Accessibility**: the Playwright E2E suite (`tests/e2e/chrome-a11y-cssom.spec.mjs`) runs an axe-core scan on every run — zero critical violations and no new serious violations are required; run `npm run test:e2e` locally to verify

## Native module note

SQLite ships as a vendored, prebuilt `better-sqlite3-multiple-ciphers` in `vendor/`; the prebuild is pinned to the Electron ABI this repo locks. If Electron is ever upgraded and a fresh clone fails on the native require, rebuild it with `node-gyp` (needs Visual Studio Build Tools on Windows) inside `vendor/better-sqlite3-multiple-ciphers/`.

## Commit conventions

- Commit messages follow `type(scope): description` with type in `feat / fix / chore / docs / refactor / test / ci`
- Split large changes into small commits; one commit does one thing
- Before committing, check the staging area for throwaway work files (`tmp_*` patch/scratch scripts, test snapshots) — they must be deleted, not committed (e.g. a `tmp_patch_tests.py` once slipped into a fix commit)

## Reporting issues

Use the [issue templates](.github/ISSUE_TEMPLATE): bugs should include reproduction steps, expected/actual behavior, and the app version (Settings → General → current version). Do not paste the contents of `todos.db` (it may contain personal schedule data).

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).

import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildTasks, formatTestCommands } from './check-changed.mjs'
import { selectImportingTests } from './check-changed-direct-tests.mjs'
import {
  collectChangedFiles,
  computePassHash,
  readPassHash,
  writePassHash
} from './check-changed-pass-cache.mjs'
import { planChangedChecks, selectTypecheckProjects } from './check-changed-selection.mjs'

const repo = path.resolve(import.meta.dirname, '../..')
const context = {
  scriptsDir: path.join(repo, 'config', 'scripts'),
  listDirectory: (directory) => readdirSync(path.join(repo, directory))
}
const checkNames = (plan) => plan.checks.map((check) => check.name)

describe('check:changed selection', () => {
  it('maps changed paths to the typecheck projects that own them', () => {
    expect(selectTypecheckProjects(['src/renderer/src/App.tsx'])).toEqual([
      'config/tsconfig.tc.web.json',
      'config/storybook/tsconfig.json'
    ])
    expect(selectTypecheckProjects(['src/renderer/src/App.test.tsx'])).toEqual([
      'config/tsconfig.tc.web.json'
    ])
    expect(selectTypecheckProjects(['src/cli/index.ts'])).toEqual(['config/tsconfig.tc.cli.json'])
    expect(selectTypecheckProjects(['src/shared/types.ts'])).toEqual([
      'config/tsconfig.node.json',
      'config/tsconfig.tc.web.json',
      'config/tsconfig.tc.cli.json',
      'config/storybook/tsconfig.json'
    ])
    expect(selectTypecheckProjects(['src/main/index.ts', 'README.md'])).toContain(
      'config/tsconfig.node.json'
    )
    expect(selectTypecheckProjects(['src/renderer/src/styles.css'])).toEqual([])
    expect(selectTypecheckProjects(['config/storybook/button.stories.tsx'])).toEqual([
      'config/tsconfig.node.json',
      'config/storybook/tsconfig.json'
    ])
    expect(selectTypecheckProjects(['plugins/issues/src/issue-ids.ts'])).toEqual([
      'config/storybook/tsconfig.json'
    ])
    expect(selectTypecheckProjects(['config/storybook/vitest.config.ts'])).toEqual([
      'config/tsconfig.node.json',
      'config/storybook/tsconfig.json'
    ])
    expect(selectTypecheckProjects(['config/storybook/tsconfig.json'])).toContain(
      'config/storybook/tsconfig.json'
    )
  })

  it('selects only Storybook for a mobile-only catalog dependency change', () => {
    const plan = planChangedChecks(['mobile/src/tasks/mobile-tasks-capability.ts'], context)
    expect(plan.typecheckProjects).toEqual(['config/storybook/tsconfig.json'])
    expect(plan.e2eTypecheck).toBe(false)
  })

  it('does not add Storybook for unrelated mobile inputs', () => {
    const files = ['mobile/src/tasks/worktree-create-capability.ts', 'mobile/package.json']
    expect(planChangedChecks(files, context).typecheckProjects).toEqual([])
    expect(planChangedChecks([...files, 'src/cli/index.ts'], context).typecheckProjects).toEqual([
      'config/tsconfig.tc.cli.json'
    ])
  })

  it('selects every project when the lockfile changes', () => {
    expect(selectTypecheckProjects(['pnpm-lock.yaml'])).toHaveLength(5)
  })

  it('runs the e2e typecheck only for test or e2e config changes', () => {
    const e2e = planChangedChecks(['tests/e2e/foo.spec.ts'], context)
    expect(e2e.e2eTypecheck).toBe(true)
    const source = planChangedChecks(['src/main/foo.ts'], context)
    expect(source.e2eTypecheck).toBe(false)
  })

  it('selects a ratchet when a baseline or its input tree changes', () => {
    expect(checkNames(planChangedChecks(['config/max-lines-baseline.txt'], context))).toContain(
      'max-lines-ratchet'
    )
    const names = checkNames(planChangedChecks(['src/main/persistence/store.ts'], context))
    expect(names).toContain('id-only-store-write-ratchet')
    expect(names).not.toContain('host-list-render-ratchet')
    expect(checkNames(planChangedChecks(['src/shared/node-runtime-pin.ts'], context))).toContain(
      'node runtime pin'
    )
  })

  it('selects every check when package.json changes', () => {
    const names = checkNames(planChangedChecks(['package.json'], context))
    expect(names).toContain('rpc params catalog')
    expect(names).toContain('main-sync-spawn-ratchet')
  })

  it('runs only a changed script when it is a check of its own', () => {
    const names = checkNames(
      planChangedChecks(['config/scripts/check-readme-local-links.mjs'], context)
    )
    expect(names).toContain('readme local links')
    expect(names).not.toContain('node runtime pin')
  })

  it('skips localization extraction for a source that names no translation API', () => {
    const readVersions = (file) =>
      file.endsWith('en.json')
        ? ['{}', '{}']
        : ['export const answer = 42\n', 'export const answer = 41\n']
    const plan = planChangedChecks(['src/main/answer.ts'], { ...context, readVersions })
    expect(checkNames(plan)).not.toContain('localization extraction')
    const translated = planChangedChecks(['src/main/answer.ts'], {
      ...context,
      readVersions: (file) =>
        file.endsWith('en.json') ? ['{}', '{}'] : ["export const label = t('a.b')\n", null]
    })
    expect(checkNames(translated)).toContain('localization extraction')
  })

  it('selects the check-changed suite when one of its modules changes', () => {
    const plan = planChangedChecks(['config/scripts/check-changed-pass-cache.mjs'], context)
    expect(plan.unitTests).toEqual({
      related: [],
      colocated: ['config/scripts/check-changed.test.mjs']
    })
  })

  it('selects no tests for a docs-only change', () => {
    expect(planChangedChecks(['README.md'], context).unitTests).toEqual({
      related: [],
      colocated: []
    })
  })
})

describe('direct test selection', () => {
  it('selects tests that import or mock a changed module and ignores transitive importers', () => {
    const selected = selectImportingTests(
      ['src/main/store.ts'],
      [
        ['src/main/store.test.ts', "import { store } from './store'"],
        ['src/main/other.test.ts', "vi.mock('./store')"],
        ['src/main/unrelated.test.ts', "import { x } from './consumer-of-store'"],
        ['src/renderer/src/view.test.ts', "import { y } from '@/lib/view'"]
      ]
    )
    expect(selected).toEqual(['src/main/store.test.ts', 'src/main/other.test.ts'])
  })

  it('lists one single-file command per selected test', () => {
    expect(
      formatTestCommands({ root: ['src/main/store.test.ts'], mobile: ['src/foo.test.ts'] })
    ).toEqual([
      'QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts src/main/store.test.ts',
      'QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm --dir mobile exec vitest run --config vitest.config.ts src/foo.test.ts'
    ])
  })
})

describe('task plan', () => {
  it('keeps typechecks in one serial task and gives each test file its own process', () => {
    const plan = {
      typecheckProjects: ['config/tsconfig.node.json'],
      e2eTypecheck: true,
      staticAnalysis: false,
      checks: []
    }
    const tasks = buildTasks(repo, plan, {
      files: [],
      mergeBase: 'HEAD',
      maxWorkers: null,
      tests: { root: ['src/a.test.ts', 'src/b.test.ts'], mobile: ['src/c.test.ts'] }
    })
    const typecheckTasks = tasks.filter((task) =>
      task.steps.some((step) => step.label?.startsWith('typecheck'))
    )
    expect(typecheckTasks).toHaveLength(1)
    expect(typecheckTasks[0].steps.map((step) => step.label)).toEqual([
      'typecheck (tsconfig.node)',
      'typecheck (e2e)'
    ])
    const testSteps = tasks.find((task) => task.name === 'unit tests').steps
    expect(
      testSteps.filter((step) => step.label?.includes('vitest')).map((step) => step.label)
    ).toEqual(['mobile vitest src/c.test.ts', 'vitest src/a.test.ts', 'vitest src/b.test.ts'])
    expect(testSteps.at(-1).args.at(-1)).toBe('src/b.test.ts')
  })
})

describe('pass cache', () => {
  let root
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'check-changed-cache-'))
    git('init', '-q')
    writeFileSync(path.join(root, '.git', 'info', 'exclude'), '.cache/\n')
    writeFileSync(path.join(root, 'a.ts'), 'export const a = 1\n')
    git('add', '.')
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('keeps a recorded pass until a changed file, the base or the mode differs', () => {
    const base = git('rev-parse', 'HEAD')
    writeFileSync(path.join(root, 'a.ts'), 'export const a = 2\n')
    const hash = computePassHash(root, base)
    writePassHash(root, hash)
    expect(readPassHash(root)).toBe(hash)
    expect(computePassHash(root, base)).toBe(hash)
    expect(computePassHash(root, base, 'tests')).not.toBe(hash)
    writeFileSync(path.join(root, 'a.ts'), 'export const a = 3\n')
    expect(computePassHash(root, base)).not.toBe(hash)
  })

  it('keeps the hash when the passing change is staged', () => {
    const base = git('rev-parse', 'HEAD')
    mkdirSync(path.join(root, 'src'))
    writeFileSync(path.join(root, 'src', 'b.ts'), 'export const b = 1\n')
    const before = computePassHash(root, base)
    git('add', '.')
    expect(computePassHash(root, base)).toBe(before)
    expect(collectChangedFiles(root, base)).toEqual(['src/b.ts'])
  })
})

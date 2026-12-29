import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'vitest'
import { runtimeComparison } from './pr-runtime-comparison.mjs'

function compare(context) {
  if (globalThis.Bun) {
    return runtimeComparison({ ...context, imports: () => new Set() })
  }
  const script = `
    import { runtimeComparison } from ${JSON.stringify(new URL('./pr-runtime-comparison.mjs', import.meta.url).href)};
    console.log(JSON.stringify(runtimeComparison({ ...${JSON.stringify(context)}, imports: () => new Set() })));
  `
  return JSON.parse(execFileSync('bun', ['--eval', script], { encoding: 'utf8' }))
}

const locked = (version) => ({ specifier: version, version })

function lockfile({
  peer = '1.0.0',
  integrity = 'old',
  browser = '1.0.0',
  devName = 'storybook',
  os
} = {}) {
  const packageManager = {
    lockfileVersion: '9.0',
    importers: { '.': { packageManagerDependencies: { pnpm: locked('12.14.0') } } },
    packages: {},
    snapshots: {}
  }
  const workspace = {
    lockfileVersion: '9.0',
    importers: {
      '.': {
        dependencies: { shipped: locked(`1.0.0(peer@${peer})`) },
        devDependencies: { [devName]: locked(browser) }
      }
    },
    packages: {
      'shipped@1.0.0': { resolution: { integrity }, ...(os ? { os } : {}) },
      [`peer@${peer}`]: { resolution: { integrity: 'peer' } },
      [`${devName}@${browser}`]: { resolution: { integrity: 'development' } }
    },
    snapshots: {
      [`shipped@1.0.0(peer@${peer})`]: { dependencies: { peer } },
      [`peer@${peer}`]: {},
      [`${devName}@${browser}`]: {}
    }
  }
  return `---\n${JSON.stringify(packageManager)}\n---\n${JSON.stringify(workspace)}\n`
}

function revisions(t, before, after) {
  const cwd = mkdtempSync(join(tmpdir(), 'runtime-comparison-'))
  t.onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '-q')
  const commit = (layout) => {
    for (const [path, body] of Object.entries(layout)) {
      const file = join(cwd, path)
      mkdirSync(dirname(file), { recursive: true })
      if (body === null) {
        rmSync(file)
      } else {
        writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body))
      }
    }
    git('add', '-A')
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'fixture'
    )
    return git('rev-parse', 'HEAD')
  }
  const base = commit({
    'package.json': {
      name: 'app',
      dependencies: { shipped: '^1.0.0' },
      devDependencies: { storybook: '1.0.0' }
    },
    'pnpm-lock.yaml': lockfile(),
    'pnpm-workspace.yaml': 'packages: []\n',
    ...before
  })
  const source = commit(after)
  const files = git('diff', '--name-only', base, source).split('\n')
  return { base, source, files, cwd }
}

test('isolates Storybook-only resolution changes in a multi-document pnpm lock', (t) => {
  const context = revisions(
    t,
    {},
    {
      'package.json': {
        name: 'app',
        dependencies: { shipped: '^1.0.0' },
        devDependencies: { storybook: '1.1.0' }
      },
      'pnpm-lock.yaml': lockfile({ browser: '1.1.0' }),
      'config/storybook/vitest.config.ts': 'export default { test: { name: "stories" } }'
    }
  )
  assert.deepEqual(compare(context), {
    compare: true,
    runtime: false,
    native: false,
    tooling: false,
    isolated: ['config/storybook/vitest.config.ts', 'package.json', 'pnpm-lock.yaml']
  })
})

test('shipped peer resolution changes are runtime changes, not intrinsically native', (t) => {
  const context = revisions(t, {}, { 'pnpm-lock.yaml': lockfile({ peer: '1.1.0' }) })
  const { runtime, native, isolated } = compare(context)
  assert.equal(runtime, true)
  assert.equal(native, false)
  assert.deepEqual(isolated, [])
})

test('an integrity change in a platform-specific shipped dependency requires native checks', (t) => {
  const context = revisions(
    t,
    { 'pnpm-lock.yaml': lockfile({ os: ['darwin'] }) },
    {
      'pnpm-lock.yaml': lockfile({ integrity: 'new', os: ['darwin'] })
    }
  )
  const { runtime, native } = compare(context)
  assert.equal(runtime, true)
  assert.equal(native, true)
})

test('a Vitest resolution change widens tests, but not shipped runtime checks', (t) => {
  const context = revisions(
    t,
    { 'pnpm-lock.yaml': lockfile({ devName: 'vitest' }) },
    {
      'pnpm-lock.yaml': lockfile({ devName: 'vitest', browser: '1.1.0' })
    }
  )
  const { runtime, tooling } = compare(context)
  assert.equal(runtime, false)
  assert.equal(tooling, true)
})

test('a package listed under devDependencies can still change the shipped bundle', (t) => {
  const context = revisions(
    t,
    { 'pnpm-lock.yaml': lockfile({ devName: 'react' }) },
    {
      'pnpm-lock.yaml': lockfile({ devName: 'react', browser: '1.1.0' })
    }
  )
  const { runtime, tooling } = compare(context)
  assert.equal(runtime, true)
  assert.equal(tooling, false)
})

test('an unchanged manifest does not excuse malformed lock evidence', (t) => {
  const context = revisions(t, {}, { 'pnpm-lock.yaml': 'lockfileVersion: 123\nunknown: true\n' })
  const { runtime, native, tooling } = compare(context)
  assert.equal(runtime, true)
  assert.equal(native, true)
  assert.equal(tooling, true)
})

test('separates plugin-private changes from a changed workspace peer contract', (t) => {
  const path = 'plugins/sample/package.json'
  const context = revisions(
    t,
    { [path]: { name: 'sample', private: true, version: '1.0.0' } },
    {
      [path]: { name: 'sample', private: true, version: '1.1.0' }
    }
  )
  assert.deepEqual(compare(context), {
    compare: false,
    runtime: false,
    native: false,
    tooling: false,
    isolated: [path]
  })
  const peerContext = revisions(
    t,
    { [path]: { name: 'sample' } },
    {
      [path]: { name: 'sample', peerDependencies: { host: '^2.0.0' } }
    }
  )
  assert.equal(compare(peerContext).runtime, true)
})

test('a routing-only edit compares evidence without forcing the root test engine', (t) => {
  const context = revisions(t, {}, { '.github/workflows/pr.yml': 'name: routing\n' })
  const { compare: compared, runtime, tooling } = compare(context)
  assert.equal(compared, true)
  assert.equal(runtime, false)
  assert.equal(tooling, false)
})

test('a changed shared E2E launcher is not isolated from check selection', (t) => {
  const context = revisions(
    t,
    { 'package.json': { scripts: { 'test:e2e': 'playwright test' } } },
    {
      'package.json': { scripts: { 'test:e2e': 'playwright test --config changed.ts' } }
    }
  )
  const { runtime, tooling, isolated } = compare(context)
  assert.equal(runtime, false)
  assert.equal(tooling, false)
  assert.deepEqual(isolated, [])
})

const DISCOVERY = 'config/scripts/ci-unit-files.mjs'
const discovery = (exclude = '') => `import { defaultExclude } from 'vitest/config'
export const UNIT_INCLUDE = [
  'src/**/*.test.ts'
]
export const UNIT_EXCLUDE = [
  ...defaultExclude,
  ${exclude}
]
export const UNIT_SETUP_FILES = [
  'config/scripts/vitest-dom-setup.ts'
]
`

test('discovery rejects a still-tracked test dropped even when full mode would run', (t) => {
  const path = 'src/example.test.ts'
  const context = revisions(
    t,
    { [DISCOVERY]: discovery(), [path]: '// unchanged test\n' },
    {
      [DISCOVERY]: discovery(`'${path}'`),
      'config/vitest.config.ts': '// a simultaneous config change also requests full mode\n'
    }
  )
  assert.throws(
    () => compare(context),
    /discovery dropped still-tracked tests: "src\/example\.test\.ts"/
  )
})

test('removing an obsolete discovery exclusion does not force the full root suite', (t) => {
  const path = 'src/example.test.ts'
  const context = revisions(
    t,
    { [DISCOVERY]: discovery(`'${path}'`), [path]: '// removed test\n' },
    {
      [DISCOVERY]: discovery(),
      [path]: null
    }
  )
  const { tooling, isolated } = compare(context)
  assert.equal(tooling, false)
  assert.deepEqual(isolated, [DISCOVERY])
})

test('an ordinary Vitest alias edit is unbounded even when dependencies do not change', (t) => {
  const path = 'config/vitest.config.ts'
  const context = revisions(
    t,
    { [path]: 'export default { resolve: { alias: { host: "./old" } } }' },
    {
      [path]: 'export default { resolve: { alias: { host: "./new" } } }'
    }
  )
  const { compare: compared, runtime, tooling } = compare(context)
  assert.equal(compared, true)
  assert.equal(runtime, false)
  assert.equal(tooling, true)
})

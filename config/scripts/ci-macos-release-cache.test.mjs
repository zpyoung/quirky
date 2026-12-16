import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { parse, parseDocument } from 'yaml'

const read = (path) => parse(readFileSync(path, 'utf8'))
const warmup = read('.github/workflows/ci-cache-warmup.yml')
const release = read('.github/workflows/release-mac-build.yml')
const archives = read('.github/actions/cache-macos-release-inputs/action.yml')
const standalone = read('.github/actions/build-standalone-quirkyd/action.yml')
const main = {
  repository: 'zpyoung/quirky',
  ref: 'refs/heads/main',
  event_name: 'push',
  workflow_ref: 'zpyoung/quirky/.github/workflows/ci-cache-warmup.yml@refs/heads/main'
}

function evaluate(source, context) {
  return runInNewContext(
    source.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replaceAll(/\.([\w]+-[\w-]+)/g, '["$1"]'),
    context
  )
}

it.each(['cache-macos-release-inputs', 'build-standalone-quirkyd'])(
  'loads %s without expanding YAML aliases unsupported by the composite runner',
  (action) => {
    const document = parseDocument(readFileSync(`.github/actions/${action}/action.yml`, 'utf8'))
    const manifest = document.toJS({ maxAliasCount: 0 })
    expect(manifest.runs.using).toBe('composite')
  }
)

it.each([
  ['compiler policy', 'config/scripts/headless-detector-compiler-cache.mjs', true, false],
  ['mobile lockfile', 'mobile/pnpm-lock.yaml', false, true],
  ['native lockfile', 'native/quirky-sidecar/Cargo.lock', false, true],
  ['shared Node pin', 'src/shared/node-runtime-pin.ts', true, true],
  ['unrelated source', 'src/renderer/src/App.tsx', false, false]
])(
  'selects only cache producers affected by a %s change within a multi-commit push',
  (_name, path, linux, macos) => {
    const cwd = mkdtempSync(join(tmpdir(), 'quirky-cache-warmup-'))
    try {
      const git = (...args) =>
        execFileSync(
          'git',
          [
            '-c',
            'core.hooksPath=/dev/null',
            '-c',
            'user.name=cache test',
            '-c',
            'user.email=cache@example.test',
            ...args
          ],
          { cwd, encoding: 'utf8' }
        ).trim()
      git('init', '--quiet')
      git('commit', '--quiet', '--allow-empty', '-m', 'Base')
      const base = git('rev-parse', 'HEAD')
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), 'first changed input\n')
      git('add', '--', path)
      git('commit', '--quiet', '-m', 'Change first input')
      writeFileSync(join(cwd, 'readme.txt'), 'unrelated last commit\n')
      git('add', '--', 'readme.txt')
      git('commit', '--quiet', '-m', 'Change unrelated file')

      const plan = warmup.jobs.changes.steps.find((step) => step.id === 'paths')
      const output = join(cwd, 'outputs')
      execFileSync('bash', ['-c', plan.run], {
        cwd,
        env: { ...process.env, PUSH_BASE: base, GITHUB_OUTPUT: output }
      })
      expect(readFileSync(output, 'utf8')).toBe(`linux=${linux}\nmacos=${macos}\n`)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  }
)

it.each([
  [{}, true],
  [{ event_name: 'workflow_dispatch' }, true],
  [{ event_name: 'pull_request_target' }, false],
  [{ repository: 'fork/quirky' }, false],
  [{ ref: 'refs/heads/qualification', event_name: 'workflow_dispatch' }, false],
  [{ ref: 'refs/tags/v2026.1216.0', event_name: 'workflow_dispatch' }, false]
])('restricts the cache producer and release archive reads (%j)', (changed, allowed) => {
  const store = archives.runs.steps.find((step) => step.id === 'store')
  const github = { ...main, ...changed }
  expect(evaluate(warmup.jobs.changes.if, { github })).toBe(allowed)
  expect(evaluate(store.if, { github, inputs: { seed: 'true' } })).toBe(allowed)
})

it('a signing dispatch can read trusted caches but cannot opt into producing them', () => {
  const store = archives.runs.steps.find((step) => step.id === 'store')
  const github = {
    ...main,
    event_name: 'workflow_dispatch',
    workflow_ref: 'zpyoung/quirky/.github/workflows/release-mac-build.yml@refs/heads/main'
  }
  expect(evaluate(store.if, { github, inputs: { seed: 'false' } })).toBe(true)
  expect(evaluate(store.if, { github, inputs: { seed: 'true' } })).toBe(false)
})

it('writes a cache miss only in the unsigned warmer, to exactly the archive the release can read', () => {
  const action = './.github/actions/cache-macos-release-inputs'
  const mac = release.jobs['build-mac'].steps
  const producer = warmup.jobs['warm-macos-release'].steps.find((step) => step.uses === action)
  const consumer = mac.find((step) => step.uses === action)
  const steps = { store: { outputs: { path: '/pnpm/store/v12' } } }
  const restores = archives.runs.steps.filter((step) => step.uses === 'actions/cache/restore@v5')
  for (const restore of restores) {
    steps[restore.id] = { outputs: { 'cache-primary-key': 'requested', 'cache-hit': '' } }
    const save = archives.runs.steps.find(
      (step) =>
        step.uses === 'actions/cache/save@v5' &&
        step.with.key === `\${{ steps.${restore.id}.outputs.cache-primary-key }}`
    )
    expect(save.with.path).toBe(restore.with.path)
    for (const [step, seeding] of [
      [producer, true],
      [consumer, false]
    ]) {
      const context = { inputs: { seed: step.with?.seed ?? archives.inputs.seed.default }, steps }
      expect(evaluate(restore.with['lookup-only'], context)).toBe(seeding)
      expect(evaluate(save.if, context)).toBe(seeding)
    }
    steps[restore.id].outputs['cache-hit'] = 'true'
    expect(evaluate(save.if, { inputs: producer.with, steps })).toBe(false)
  }
  expect(restores.map((step) => step.id)).toEqual(['pnpm', 'electron', 'node', 'rust'])
  expect(restores.find((step) => step.id === 'node').with['restore-keys']).toBeUndefined()
  expect(
    mac.some((step) => step.uses === 'actions/cache@v5' || step.uses === 'actions/cache/save@v5')
  ).toBe(false)
  const node = mac.find((step) => step.uses === 'actions/setup-node@v6')
  expect(node.with.cache).toBeUndefined()
  expect(node.with['package-manager-cache']).toBe(false)
})

it('uses the existing Bun and Rust archives without post-job saves in the standalone signer', () => {
  const lane = release.jobs['standalone-quirkyd'].steps.find(
    (step) => step.uses === './.github/actions/build-standalone-quirkyd'
  )
  const github = { ...main, event_name: 'workflow_dispatch' }
  const context = {
    github,
    inputs: lane.with,
    steps: { 'bun-cache': { outputs: { key: 'bun-exact' } } }
  }
  const steps = standalone.runs.steps.filter((step) => !step.if || evaluate(step.if, context))
  expect(
    steps.filter((step) => step.uses?.startsWith('actions/cache')).map((step) => step.uses)
  ).toEqual(['actions/cache/restore@v5', 'actions/cache/restore@v5'])
  const bun = steps.find((step) => step.uses?.startsWith('oven-sh/setup-bun@'))
  expect(evaluate(bun.with['no-cache'], context)).toBe(true)
  const install = steps.find((step) => step.uses === './.github/actions/install-node-dependencies')
  expect(evaluate(install.with['cache-pnpm-store'], context)).toBe('restore-only')
})

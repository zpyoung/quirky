import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { runProcessSync } from '@quirky/process-host'
import { unitPlanDigest } from './ci-unit-plan-evidence.mjs'

const directories = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function repository(testSource = "import './value'") {
  const root = mkdtempSync(join(tmpdir(), 'quirky-unit-plan-'))
  directories.push(root)
  const git = (args) => {
    const result = runProcessSync({
      program: 'git',
      args: [
        '-c',
        'user.name=CI Test',
        '-c',
        'user.email=ci-test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args
      ],
      cwd: root
    })
    expect(result.code, result.stderr).toBe(0)
    return result.stdout.trim()
  }
  const write = (file, contents) => writeFileSync(join(root, file), contents)
  const commit = () => {
    git(['add', '-A'])
    git(['commit', '--quiet', '-m', 'fixture'])
    return git(['rev-parse', 'HEAD'])
  }
  mkdirSync(join(root, 'src'))
  git(['init', '--quiet'])
  write('src/value.ts', 'export const value = 1')
  write('src/consumer.test.ts', testSource)
  write('src/unrelated.test.ts', 'export const unrelated = true')
  const base = commit()
  function prMerge() {
    const head = commit()
    const merge = git(['commit-tree', `${head}^{tree}`, '-p', base, '-p', head, '-m', 'PR merge'])
    git(['checkout', '--quiet', '--detach', merge])
    return merge
  }
  function plan(env = {}) {
    const sourceSha = git(['rev-parse', 'HEAD'])
    const outputPath = join(root, 'outputs')
    const result = runProcessSync({
      program: process.env.QUIRKY_TEST_NODE_EXECUTABLE ?? process.execPath,
      args: [fileURLToPath(new URL('./ci-unit-plan.mjs', import.meta.url))],
      cwd: root,
      env: {
        ...process.env,
        QUIRKY_BACKGROUND_LAUNCH: '1',
        QUIRKY_UNIT_SELECTION_MODE: 'selected',
        QUIRKY_UNIT_SELECTION_CONTEXT: '',
        QUIRKY_UNIT_SELECTION_BASE_SHA: '',
        QUIRKY_UNIT_FULL_SHARD_COUNT: '5',
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_REF: 'refs/pull/42/merge',
        QUIRKY_PULL_REQUEST_DRAFT: 'false',
        GITHUB_SHA: sourceSha,
        GITHUB_RUN_ID: '42',
        GITHUB_RUN_ATTEMPT: '1',
        GITHUB_OUTPUT: outputPath,
        GITHUB_STEP_SUMMARY: join(root, 'summary'),
        ...env
      }
    })
    if (result.code !== 0) {
      return { result }
    }
    const bytes = readFileSync(join(root, 'ci-shards/unit-selection.json'))
    return { result, plan: JSON.parse(bytes), output: readFileSync(outputPath, 'utf8'), bytes }
  }
  return { root, git, write, commit, base, prMerge, plan }
}

it('uses the ready PR merge parent, ignoring a dispatched base override', () => {
  const repo = repository()
  repo.write('src/value.ts', 'export const value = 2')
  const head = repo.prMerge()
  const { result, plan, bytes, output } = repo.plan({ QUIRKY_UNIT_SELECTION_BASE_SHA: head })
  expect(result.code, result.stderr).toBe(0)
  expect(plan).toMatchObject({
    sourceSha: head,
    baseSha: repo.base,
    mode: 'selected',
    files: ['src/consumer.test.ts', 'src/unrelated.test.ts'],
    executionFiles: ['src/consumer.test.ts'],
    shards: [{ index: 1, count: 1 }]
  })
  expect(output).toContain(
    `mode=selected\nsource_sha=${head}\nbase_sha=${repo.base}\nplan_sha256=${unitPlanDigest(bytes)}\n`
  )
})

it('keeps full execution on a real shadow run while reporting omitted candidates', () => {
  const repo = repository()
  repo.write('src/value.ts', 'export const value = 2')
  repo.prMerge()
  const { result, plan } = repo.plan({ QUIRKY_UNIT_SELECTION_MODE: 'shadow' })
  expect(result.code, result.stderr).toBe(0)
  expect(plan).toMatchObject({
    mode: 'shadow',
    selectionAvailable: true,
    candidateFiles: ['src/consumer.test.ts'],
    executionFiles: ['src/consumer.test.ts', 'src/unrelated.test.ts']
  })
})

it.each([
  'draft',
  'fork-head-checkout',
  'missing-parent',
  'unresolved-package',
  'rename',
  'delete'
])('retains full coverage when unit selection cannot prove the diff: %s', (reason) => {
  const repo = repository(
    reason === 'unresolved-package' ? "import '@quirky/missing-package'" : undefined
  )
  repo.write('src/value.ts', 'export const value = 2')
  if (reason === 'rename') {
    repo.git(['mv', 'src/value.ts', 'src/renamed.ts'])
    repo.write('src/consumer.test.ts', "import './renamed'")
  } else if (reason === 'delete') {
    rmSync(join(repo.root, 'src/value.ts'))
    repo.write('src/consumer.test.ts', 'export const local = true')
  }
  if (reason === 'missing-parent') {
    repo.commit()
  } else {
    repo.prMerge()
  }

  const { result, plan } = repo.plan({
    ...(reason === 'draft' ? { QUIRKY_PULL_REQUEST_DRAFT: 'true' } : {}),
    ...(reason === 'fork-head-checkout' ? { GITHUB_REF: 'refs/heads/feature' } : {})
  })
  expect(result.code, result.stderr).toBe(0)
  expect(plan).toMatchObject({
    mode: 'full',
    selectionAvailable: false,
    executionFiles: ['src/consumer.test.ts', 'src/unrelated.test.ts']
  })
  expect(plan.shards).toHaveLength(5)
})

it('compares an explicit ancestor only for a dispatched reference', () => {
  const repo = repository()
  repo.write('src/value.ts', 'export const value = 2')
  const head = repo.commit()
  const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/reference-branch',
    QUIRKY_UNIT_SELECTION_CONTEXT: 'reference'
  }
  const valid = repo.plan({ ...env, QUIRKY_UNIT_SELECTION_BASE_SHA: repo.base })
  expect(valid.result.code, valid.result.stderr).toBe(0)
  expect(valid.plan).toMatchObject({ sourceSha: head, baseSha: repo.base, mode: 'selected' })
  const same = repo.plan({ ...env, QUIRKY_UNIT_SELECTION_BASE_SHA: head })
  expect(same.result.code, same.result.stderr).toBe(0)
  expect(same.plan.mode).toBe('full')
  const scheduled = repo.plan({
    ...env,
    GITHUB_EVENT_NAME: 'schedule',
    QUIRKY_UNIT_SELECTION_BASE_SHA: repo.base
  })
  expect(scheduled.result.code, scheduled.result.stderr).toBe(0)
  expect(scheduled.plan.mode).toBe('full')
})

it.each(['5', '8', '10', '14', '20', '22', '24', '0', 'invalid'])(
  'preserves scheduled full coverage at shard count %s',
  (count) => {
    const repo = repository()
    const { result, plan } = repo.plan({
      GITHUB_EVENT_NAME: 'schedule',
      QUIRKY_UNIT_FULL_SHARD_COUNT: count
    })
    if (count === '0' || count === 'invalid') {
      expect(result.code).not.toBe(0)
      expect(result.stderr).toContain('QUIRKY_UNIT_FULL_SHARD_COUNT must be')
    } else {
      expect(result.code, result.stderr).toBe(0)
      expect(plan.mode).toBe('full')
      expect(plan.executionFiles).toEqual(['src/consumer.test.ts', 'src/unrelated.test.ts'])
      expect(plan.shards).toEqual(
        Array.from({ length: Number(count) }, (_, index) => ({
          index: index + 1,
          count: Number(count)
        }))
      )
    }
  }
)

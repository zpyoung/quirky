import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { runProcessSync } from '@quirky/process-host'
import { unitPlanDigest } from './ci-unit-plan-evidence.mjs'
import { isWorkflowPath, workflowContractFiles } from './ci-unit-files-workflow-contracts.mjs'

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
  const write = (file, contents) => {
    const path = join(root, file)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, contents)
  }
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
  function plan(env = {}, route = {}) {
    const sourceSha = git(['rev-parse', 'HEAD'])
    const outputPath = join(root, 'outputs')
    const routePath = join(root, 'routing.json')
    const isPr = !env.GITHUB_EVENT_NAME || env.GITHUB_EVENT_NAME === 'pull_request'
    const changed = git(['diff', '--name-only', '--no-renames', base, sourceSha])
      .split('\n')
      .filter(Boolean)
    if (isPr) {
      write(
        'routing.json',
        JSON.stringify({
          base,
          source: sourceSha,
          files: changed,
          full: false,
          workflow_contracts: changed.some(isWorkflowPath),
          isolated: [],
          ...route
        })
      )
    }
    const result = runProcessSync({
      program: process.env.QUIRKY_TEST_NODE_EXECUTABLE ?? process.execPath,
      args: [fileURLToPath(new URL('./ci-unit-plan.mjs', import.meta.url))],
      cwd: root,
      env: {
        ...process.env,
        QUIRKY_BACKGROUND_LAUNCH: '1',
        QUIRKY_UNIT_SELECTION_MODE: 'selected',
        QUIRKY_PR_PLAN: isPr ? routePath : '',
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

it.each(['unresolved-package', 'rename', 'delete'])(
  'retains full coverage when unit selection cannot prove coverage: %s',
  (reason) => {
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
    const source = repo.prMerge()
    const { result, plan } = repo.plan()
    expect(result.code, result.stderr).toBe(0)
    expect(plan).toMatchObject({
      mode: 'full',
      baseSha: repo.base,
      sourceSha: source,
      selectionAvailable: false,
      executionFiles: ['src/consumer.test.ts', 'src/unrelated.test.ts']
    })
    expect(plan.shards).toHaveLength(5)
  }
)

it('does not silently accept missing or mismatched PR routing evidence', () => {
  const repo = repository()
  repo.write('src/value.ts', 'export const value = 2')
  repo.prMerge()
  for (const result of [
    repo.plan({ QUIRKY_PR_PLAN: '' }).result,
    repo.plan({ GITHUB_REF: 'refs/heads/feature' }).result,
    repo.plan({}, { source: repo.base }).result,
    repo.plan({}, { base: 'wrong' }).result,
    repo.plan({}, { workflow_contracts: true }).result,
    repo.plan({}, { files: [] }).result
  ]) {
    expect(result.code).not.toBe(0)
    expect(result.stderr).toMatch(/requires|routing evidence/)
  }
})

it.each([
  ['node-server-tests', 'quirkyd-mobile-web-bundle'],
  ['terminal-rendering-e2e', 'release-cut-token-permissions'],
  ['unit-plan', 'release-cut-token-permissions'],
  ['unit-darwin', 'release-cut-token-permissions']
])('requires the YAML reader for %s even without source changes', (name, contract) => {
  expect(workflowContractFiles([`.github/workflows/${name}.yml`])).toContain(
    `config/scripts/${contract}.test.mjs`
  )
})

const workflow = '.github/workflows/mobile.yml'
const renamed = 'docs/mobile.md'
const workflowContents = 'on: workflow_dispatch'
const mandatory = [
  'config/scripts/ci-draft-pr-admission.test.mjs',
  'config/scripts/ci-pr-concurrency-keys.test.mjs',
  'config/scripts/ci-closed-pr-cancellation.test.mjs',
  'config/scripts/pr-aggregate-gate.test.mjs',
  'config/scripts/pr-ready-check-gate.test.mjs'
]

function workflowRepository(operation, workflowPath = workflow) {
  const repo = repository()
  const deletedYaml = '.github/ISSUE_TEMPLATE/obsolete.yml'
  for (const contract of workflowContractFiles([workflowPath])) {
    repo.write(contract, 'export const fixture = true')
  }
  if (['delete', 'rename out', 'mixed'].includes(operation)) {
    repo.write(workflowPath, workflowContents)
  }
  if (operation === 'rename in') {
    repo.write(renamed, workflowContents)
  } else if (operation === 'deleted YAML') {
    repo.write(deletedYaml, 'name: obsolete')
  }
  // Keep the contract fixtures on both sides of the synthetic merge.
  repo.git(['add', '-A'])
  repo.git(['commit', '--amend', '--no-edit', '--quiet'])
  const base = repo.git(['rev-parse', 'HEAD'])
  if (operation === 'delete') {
    repo.git(['rm', workflowPath])
  } else if (operation === 'rename out') {
    repo.write(renamed, workflowContents)
    repo.git(['rm', workflowPath])
  } else if (operation === 'rename in') {
    repo.write(workflowPath, workflowContents)
    repo.git(['rm', renamed])
  } else if (operation === 'unrelated') {
    repo.write('src/value.ts', 'export const value = 2')
  } else {
    repo.write(workflowPath, `${workflowContents}\n# enabled`)
    if (operation === 'deleted YAML') {
      repo.git(['rm', deletedYaml])
    }
    if (operation === 'mixed') {
      repo.write('src/value.ts', 'export const value = 2')
    }
  }
  const head = repo.commit()
  const source = repo.git([
    'commit-tree',
    `${head}^{tree}`,
    '-p',
    base,
    '-p',
    head,
    '-m',
    'PR merge'
  ])
  repo.git(['checkout', '--quiet', '--detach', source])
  const files = repo.git(['diff', '--name-only', '--no-renames', base, source]).split('\n')
  return { ...repo, route: { base, files, isolated: files.filter((file) => file === renamed) } }
}

it.each(['add', 'delete', 'rename out', 'rename in', 'mixed', 'unrelated'])(
  'regression #1771: treats %s according to both sides of the PR diff',
  (operation) => {
    const repo = workflowRepository(operation)
    const selected = operation !== 'unrelated'
    const { result, plan, output } = repo.plan(
      {},
      {
        ...repo.route,
        workflow_contracts: selected
      }
    )
    expect(result.code, result.stderr).toBe(0)
    expect(plan.mode).toBe('selected')
    expect(plan.workflowPaths).toEqual(selected ? [workflow] : [])
    expect(output).toContain(`workflow_contracts=${selected}\n`)
    if (selected) {
      expect(plan.workflowContracts).toEqual(
        expect.arrayContaining([...mandatory, 'config/scripts/mobile-test-change-scope.test.mjs'])
      )
      expect(plan.executionFiles).toEqual(expect.arrayContaining(plan.workflowContracts))
    } else {
      expect(plan.workflowContracts).toEqual([])
    }
    expect(plan.executionFiles.includes('src/consumer.test.ts')).toBe(
      operation === 'mixed' || operation === 'unrelated'
    )
    expect(plan.executionFiles).not.toContain('src/unrelated.test.ts')
  }
)

it('retains mandatory contracts in forced full mode and rejects missing discovery evidence', () => {
  const repo = workflowRepository('add')
  const { result, plan, output } = repo.plan({}, { ...repo.route, full: true })
  expect(result.code, result.stderr).toBe(0)
  expect(plan.mode).toBe('full')
  expect(plan.baseSha).toBe(repo.route.base)
  expect(plan.workflowContracts).toEqual(expect.arrayContaining(mandatory))
  expect(plan.executionFiles).toEqual(expect.arrayContaining(mandatory))
  expect(output).toContain('workflow_contracts=true\n')

  rmSync(join(repo.root, mandatory[0]))
  for (const full of [false, true]) {
    const missing = repo.plan({}, { ...repo.route, full }).result
    expect(missing.code).not.toBe(0)
    expect(missing.stderr).toContain('Missing required workflow contracts')
  }
})

it('uses validated PR path evidence rather than substituting a fresh Git diff', () => {
  const repo = workflowRepository('add')
  const { result, plan } = repo.plan(
    {},
    {
      ...repo.route,
      // A synthetic guarded-plan path also tests the workflow-only shortcut:
      // never attempt to load a dependency graph on this path.
      files: ['.github/workflows/new-workflow.yml'],
      workflow_contracts: true
    }
  )
  expect(result.code, result.stderr).toBe(0)
  expect(plan.workflowPaths).toEqual(['.github/workflows/new-workflow.yml'])
  expect(plan.executionFiles).toEqual(expect.arrayContaining(mandatory))
  expect(plan.executionFiles).not.toContain('config/scripts/mobile-test-change-scope.test.mjs')
})

it('does not widen an otherwise focused PR for safely isolated symlink metadata', () => {
  const repo = repository()
  repo.write('src/value.ts', 'export const value = 2')
  symlinkSync('src/value.ts', join(repo.root, 'AGENTS.md'))
  repo.prMerge()
  const { result, plan } = repo.plan({}, { isolated: ['AGENTS.md'] })
  expect(result.code, result.stderr).toBe(0)
  expect(plan).toMatchObject({
    mode: 'selected',
    executionFiles: ['src/consumer.test.ts'],
    workflowContracts: []
  })
})

it.each([
  ['add', '.github/workflows/pr.yml'],
  ['deleted YAML', '.github/workflows/arbitrary.yml']
])('uses the reference Git diff for %s without fanning out the root suite', (operation, file) => {
  const repo = workflowRepository(operation, file)
  const { result, plan, output } = repo.plan({
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/reference-branch',
    QUIRKY_UNIT_SELECTION_CONTEXT: 'reference',
    QUIRKY_UNIT_SELECTION_BASE_SHA: repo.route.base,
    QUIRKY_UNIT_SELECTION_MODE: ''
  })
  expect(result.code, result.stderr).toBe(0)
  expect(plan).toMatchObject({
    mode: 'selected',
    baseSha: repo.route.base,
    workflowPaths: [file],
    workflowContracts: expect.arrayContaining(mandatory)
  })
  expect(plan.executionFiles).not.toContain('src/unrelated.test.ts')
  expect(output).toContain('workflow_contracts=true\n')
  if (file.endsWith('/pr.yml')) {
    expect(plan.executionFiles).toEqual(
      expect.arrayContaining([
        'config/scripts/pr-reference-selection.test.mjs',
        'config/scripts/pr-check-plan.test.mjs'
      ])
    )
  }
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

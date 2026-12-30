import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { parse } from 'yaml'
import { planE2eRequest } from './ci-e2e-request.mjs'
import {
  findRerunEvidence,
  planE2eRerun,
  readRerunEvidence,
  STORYBOOK_GROUPS
} from './ci-e2e-rerun.mjs'
import { compileAggregateExpression } from './pr-aggregate-gate-context.mjs'

const sourceSha = 'a'.repeat(40)
const spec = (name) => `tests/e2e/${name}.spec.ts`
const MARKDOWN = spec('headless-serve-mobile-markdown')
const SSH = spec('ssh-quirkyd-idle-exit')
const FIRST_PAINT = spec('worktree-switch-first-paint')
const SERVE_STEPS = [
  'Switch serve hosts on one profile',
  'Phone Markdown on headless quirkyd serve',
  'Layout oracle on headless serve (quirkyd and Electron)'
]

const outcome = (status) =>
  status === 'did not run'
    ? { status: 'skipped', results: [] }
    : {
        status,
        results: [
          {
            status: status === 'expected' ? 'passed' : status === 'skipped' ? 'skipped' : 'failed',
            errors: []
          }
        ]
      }

/** A Playwright report with one test per `[file, status, repeats]`. */
function report(entries, errors = []) {
  return {
    errors,
    suites: entries.map(([file, status, repeats = 1]) => ({
      title: file,
      file: `${file}.spec.ts`,
      specs: Array.from({ length: repeats }, (_, index) => ({
        id: `${file}-${index}`,
        file: `${file}.spec.ts`,
        line: 1,
        column: 1,
        title: 'works',
        tests: [{ projectName: 'electron-headless', ...outcome(status) }]
      }))
    }))
  }
}

const FILES = [['a', 'b'], ['c']]
const assignment = (selectedShard, fields = {}) => ({
  sourceSha,
  selectedShard,
  shards: FILES.map((names) => ({ files: names.map((name) => `${name}.spec.ts`) })),
  testsByFile: Object.fromEntries(
    FILES.flat().map((name) => [`${name}.spec.ts`, [`electron-headless:${name}-0`]])
  ),
  ...fields
})
const fullRecord = {
  version: 2,
  source_sha: sourceSha,
  full_suite: true,
  run_full_matrix: true,
  managed_specs: '',
  managed_ssh_shards: ['1/2', '2/2'],
  storybook_groups: STORYBOOK_GROUPS,
  headless: false,
  project_specs: [],
  lanes: [],
  routes: { network: true, managed: true, mode: true, oracle: true, markdown: true },
  repeat: 1
}
const success = (name, steps = []) => ({
  name,
  conclusion: 'success',
  steps: steps.map((step) => ({ name: step, conclusion: 'success' }))
})
const passedJobs = [
  success('e2e 1-of-2', ['Run worktree first-paint benchmark']),
  success('ssh browser network route'),
  success('quirky serve Electron/quirkyd mode switch (D7)', SERVE_STEPS),
  success('ssh on managed quirkyd (Docker 1/2)'),
  success('ssh on managed quirkyd (Docker 2/2)'),
  ...STORYBOOK_GROUPS.map((group) => success(`Storybook browser batch group ${group}`))
]
const shard = (index, entries, fields) => ({
  assignment: assignment(index, fields),
  lane: null,
  results: entries && report(entries)
})
const secondShard = shard(2, [['c', 'expected']])
const rerunFull = (reports, options = {}) =>
  planE2eRerun({ record: fullRecord, reports, jobs: passedJobs, ...options })

describe('rerunning a full suite', () => {
  it('selects failed files and leaves proven files and hosts alone', () => {
    const plan = rerunFull([
      shard(1, [
        ['a', 'unexpected'],
        ['b', 'expected']
      ]),
      secondShard
    ])
    expect(plan.whole).toBe(false)
    expect(plan.headless).toBe(true)
    expect(plan.hosts).toMatchObject({
      general: [spec('a')],
      network: false,
      managed: false,
      mode: false,
      oracle: false,
      markdown: false,
      managed_specs: []
    })
  })

  it.each([
    ['a file missing from the report', shard(1, [['a', 'expected']]), [spec('b')]],
    [
      'a test that never ran',
      shard(1, [
        ['a', 'expected'],
        ['b', 'did not run']
      ]),
      [spec('b')]
    ],
    [
      'an unexpected extra test',
      shard(1, [
        ['a', 'expected'],
        ['b', 'expected', 2]
      ]),
      [spec('b')]
    ],
    ['a shard with no report', shard(1, null), [spec('a'), spec('b')]]
  ])('counts %s as unproven', (_, first, general) => {
    expect(rerunFull([first, secondShard]).hosts.general).toEqual(general)
  })

  it('reruns every file of a shard whose report has run errors or whose evidence is gone', () => {
    const broken = shard(1, [
      ['a', 'expected'],
      ['b', 'expected']
    ])
    broken.results.errors.push({ message: 'worker crashed' })
    expect(rerunFull([broken, secondShard]).hosts.general).toEqual([spec('a'), spec('b')])
    expect(rerunFull([secondShard]).hosts.general).toEqual([spec('a'), spec('b')])
  })

  it('repeats the whole suite when shard evidence is absent, contradictory or duplicated', () => {
    const elsewhere = shard(1, [['a', 'expected']], { sourceSha: 'b'.repeat(40) })
    const replanned = shard(1, [['a', 'expected']], { shards: [{ files: ['a.spec.ts'] }] })
    for (const reports of [
      [],
      [elsewhere, secondShard],
      [replanned, secondShard],
      [secondShard, secondShard]
    ]) {
      expect(rerunFull(reports)).toMatchObject({ whole: true, test_files: '', hosts: null })
    }
    const readable = [shard(1, [['a', 'unexpected']]), secondShard]
    expect(rerunFull(readable, { sourceSha: 'b'.repeat(40) })).toMatchObject({
      whole: true,
      test_files: '',
      reason: expect.stringContaining('previous passes do not apply')
    })
  })

  it('keeps each host separate, so a quirkyd-only failure reruns only on quirkyd', () => {
    const passing = [
      shard(1, [
        ['a', 'expected'],
        ['b', 'expected']
      ]),
      secondShard
    ]
    const withJob = (name, change) =>
      passedJobs.map((job) => (job.name === name ? change(job) : job))
    const failStep = (index) => (job) => ({
      ...job,
      conclusion: 'failure',
      steps: job.steps.map((step, position) =>
        position === index ? { ...step, conclusion: 'failure' } : step
      )
    })
    const serve = 'quirky serve Electron/quirkyd mode switch (D7)'
    const markdown = rerunFull(passing, { jobs: withJob(serve, failStep(1)) })
    expect(markdown.hosts).toMatchObject({
      general: [],
      markdown: true,
      mode: false,
      oracle: false
    })
    expect(JSON.parse(markdown.test_files)).toEqual([MARKDOWN])
    const oneShard = rerunFull(passing, {
      jobs: passedJobs.filter(({ name }) => name !== 'ssh on managed quirkyd (Docker 2/2)')
    })
    expect(oneShard).toMatchObject({
      managed_ssh_shards: ['2/2'],
      hosts: { managed: true, managed_specs: ['tests/e2e/ssh-quirkyd-'], storybook_groups: [] }
    })
    const missing = rerunFull(passing, { jobs: passedJobs.slice(0, 2) })
    expect(missing.hosts).toMatchObject({ mode: true, oracle: true, markdown: true, managed: true })
    expect(missing.hosts.managed_specs).toEqual(['tests/e2e/ssh-quirkyd-'])
    const benchmark = rerunFull(passing, { jobs: withJob('e2e 1-of-2', failStep(0)) })
    expect(benchmark.hosts).toMatchObject({ general: [], benchmark: true })
    expect(JSON.parse(benchmark.test_files)).toEqual([FIRST_PAINT])
    expect(() => rerunFull(passing)).toThrow('nothing to rerun')
  })
})

describe('rerunning selected specs', () => {
  const lanes = [
    { specs: [spec('a'), spec('b')], repeat: 3, index: 1, count: 2 },
    { specs: [spec('a'), spec('b')], repeat: 2, index: 2, count: 2 }
  ]
  const record = {
    ...fullRecord,
    full_suite: false,
    run_full_matrix: false,
    managed_specs: JSON.stringify([SSH]),
    managed_ssh_shards: ['1/1'],
    storybook_groups: [],
    lanes,
    routes: { network: false, managed: true, mode: false, oracle: false, markdown: false },
    repeat: 5
  }
  const lane = (index, entries) => ({
    assignment: null,
    lane: lanes[index],
    sourceSha,
    discovery: report([
      ['a', 'did not run'],
      ['b', 'did not run']
    ]),
    results: report(entries)
  })
  const passed = [
    lane(0, [
      ['a', 'expected', 3],
      ['b', 'expected', 3]
    ]),
    lane(1, [
      ['a', 'expected', 2],
      ['b', 'expected', 2]
    ])
  ]
  const jobs = [success('ssh on managed quirkyd (Docker 1/1)')]
  const rerun = (reports, options = {}) => planE2eRerun({ record, reports, jobs, ...options })

  it('requires every requested repeat on every lane', () => {
    const short = lane(1, [
      ['a', 'expected', 2],
      ['b', 'expected', 1]
    ])
    expect(rerun([passed[0], short]).hosts).toMatchObject({ general: [spec('b')], managed: false })
    expect(rerun([passed[0]]).hosts.general).toEqual([spec('a'), spec('b')])
    expect(rerun([passed[0], passed[1], passed[1]]).hosts.general).toEqual([spec('a'), spec('b')])
  })

  it('repeats only the original scope when the requested revision changes', () => {
    const result = rerun(passed, { sourceSha: 'b'.repeat(40) })
    expect(result).toMatchObject({ whole: true })
    expect(JSON.parse(result.test_files)).toEqual([spec('a'), spec('b'), SSH])
  })

  it('does not count skipped, missing-discovery, or wrong-source results', () => {
    const short = lane(1, [
      ['a', 'expected', 2],
      ['b', 'skipped', 2]
    ])
    expect(rerun([passed[0], short]).hosts.general).toEqual([spec('b')])
    for (const invalid of [
      { discovery: null },
      { sourceSha: 'b'.repeat(40) },
      {
        results: {
          ...passed[1].results,
          config: { metadata: { sourceCommit: 'b'.repeat(40) } }
        }
      }
    ]) {
      expect(rerun([passed[0], { ...passed[1], ...invalid }]).hosts.general).toEqual([
        spec('a'),
        spec('b')
      ])
    }
  })

  it('does not infer that an omitted test passed just because every reported test repeated', () => {
    const incomplete = lane(1, [
      ['a', 'expected', 2],
      ['b', 'expected', 2]
    ])
    incomplete.discovery.suites[1].specs.push({
      ...incomplete.discovery.suites[1].specs[0],
      id: 'second-test',
      title: 'missing from results'
    })
    expect(rerun([passed[0], incomplete]).hosts.general).toEqual([spec('b')])
  })

  it('repeats a lane when Playwright passed but a downstream UI receipt check failed', () => {
    const missingReceipt = {
      ...success('changed e2e specs 1/2', ['Run changed E2E specs']),
      conclusion: 'failure'
    }
    expect(rerun(passed, { jobs: [...jobs, missingReceipt] }).hosts.general).toEqual([
      spec('a'),
      spec('b')
    ])
  })

  it('keeps the screenshot harness when another failure prevented its proof from publishing', () => {
    const names = ['ui-evidence', 'broken', 'ok']
    const selected = { specs: names.map(spec), repeat: 1, index: 1, count: 1 }
    const evidence = {
      lane: selected,
      sourceSha,
      discovery: report(names.map((name) => [name, 'did not run'])),
      results: report([
        ['ui-evidence', 'expected'],
        ['broken', 'unexpected'],
        ['ok', 'expected']
      ])
    }
    const job = {
      name: 'changed e2e specs',
      conclusion: 'failure',
      steps: [{ name: 'Run changed E2E specs', conclusion: 'failure' }]
    }
    const result = planE2eRerun({
      record: { ...record, lanes: [selected] },
      reports: [evidence],
      jobs: [...jobs, job]
    })
    expect(result.hosts.general).toEqual([spec('broken'), spec('ui-evidence')])
  })

  it('retains only the requested SSH specs if that host was cancelled', () => {
    const managed = rerun(passed, { jobs: [{ ...jobs[0], conclusion: 'cancelled' }] })
    expect(managed.hosts).toMatchObject({ general: [], managed: true, managed_specs: [SSH] })
  })
})

describe('planning the rerun request', () => {
  const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_ACTOR: 'agent',
    REQUESTED_REF: 'refs/heads/main',
    MANAGED_SSH_SHARDS: 'auto'
  }
  const plan = (fields, overrides = {}) =>
    planE2eRequest(
      { ...env, ...overrides },
      { sourceSha, workflowBytes: 'e2e', timings: {}, ...fields }
    )
  const hosts = {
    general: [],
    network: false,
    managed: false,
    mode: false,
    oracle: false,
    markdown: true,
    managed_specs: []
  }
  const rerun = {
    rerun_of: 7,
    source_sha: sourceSha,
    test_files: JSON.stringify([MARKDOWN]),
    hosts,
    repeat: 1,
    managed_ssh_shards: ['1/2', '2/2']
  }

  it('never shares a full or ordinary request’s identity, but can share its build', () => {
    const full = plan({}, { TEST_FILES_JSON: '' })
    const ordinary = plan({}, { TEST_FILES_JSON: JSON.stringify([MARKDOWN]) })
    const partial = plan({ rerun })
    expect(full.full_suite).toBe(true)
    expect(partial.full_suite).toBe(false)
    expect(new Set([full, ordinary, partial].map((entry) => entry.request_key)).size).toBe(3)
    expect(partial.build_key).toBe(full.build_key)
    expect(ordinary.lanes).toHaveLength(1)
    expect(partial).toMatchObject({ lanes: [], needs_build: true, managed_specs: '[]' })
    expect(partial.routes).toMatchObject({ markdown: true, serve: true, mode: false })
  })

  it('repeats specs as often as the original request unless asked otherwise', () => {
    const repeated = { ...rerun, repeat: 4, hosts: { ...hosts, general: [spec('a')] } }
    const count = (result) => result.lanes.reduce((sum, lane) => sum + lane.repeat, 0)
    expect(count(plan({ rerun: repeated }))).toBe(4)
    expect(count(plan({ rerun: repeated }, { REPEAT_EACH: '1' }))).toBe(1)
    expect(count(plan({ rerun: repeated }, { REPEAT_EACH: '2' }))).toBe(2)
  })

  it('executes a whole fallback without recording or deduping it as an ordinary full suite', () => {
    const whole = plan({ rerun: { ...rerun, test_files: '', hosts: null } })
    expect(whole).toMatchObject({ full_suite: false, run_full_matrix: true })
    expect(whole.managed_ssh_shards).toEqual(['1/2', '2/2'])
    expect(whole.request_key).not.toBe(plan({}, { TEST_FILES_JSON: '' }).request_key)
    expect(() => plan({ rerun: { ...rerun, source_sha: 'b'.repeat(40) } })).toThrow(
      'checkout differs'
    )
  })

  it('routes a Storybook-only rerun to its original browser group, not the full or changed matrix', () => {
    const workflow = parse(readFileSync('.github/workflows/e2e.yml', 'utf8'))
    const jobs = passedJobs.filter(({ name }) => name !== 'Storybook browser batch group 3')
    const selected = rerunFull(
      [
        shard(1, [
          ['a', 'expected'],
          ['b', 'expected']
        ]),
        secondShard
      ],
      { jobs }
    )
    const planned = plan({ rerun: { ...rerun, ...selected } })
    expect(planned).toMatchObject({ needs_build: true, storybook_groups: [3], lanes: [] })
    const outputs = Object.fromEntries(
      Object.entries(planned).map(([key, value]) => [
        key,
        typeof value === 'object' ? JSON.stringify(value) : String(value)
      ])
    )
    const context = {
      needs: { plan: { outputs } },
      github: { event_name: 'workflow_dispatch' },
      inputs: {}
    }
    const enabled = (job) =>
      compileAggregateExpression(
        workflow.jobs[job].if,
        Object.keys(context)
      )(context).coerceString()
    expect(enabled('e2e')).toBe('false')
    expect(enabled('changed-e2e')).toBe('false')
    expect(enabled('storybook-browser')).toBe('true')
    const matrix = compileAggregateExpression(
      workflow.jobs['storybook-browser'].strategy.matrix.group
    )
    expect(
      matrix(context)
        .values()
        .map(({ value }) => value)
    ).toEqual([3])
  })
})

describe('finding evidence', () => {
  const env = { GITHUB_REPOSITORY_ID: '5' }
  const run = {
    id: 7,
    repository: { id: 5 },
    head_repository: { id: 5 },
    path: '.github/workflows/e2e.yml@refs/heads/main',
    event: 'workflow_dispatch',
    status: 'completed'
  }
  const job = (name, run_attempt, started_at, conclusion = 'success') => ({
    name,
    run_attempt,
    started_at,
    conclusion,
    steps: []
  })
  const artifact = (id, name, fields = {}) => ({
    id,
    name,
    digest: `sha256:${'f'.repeat(64)}`,
    ...fields
  })
  const api =
    (latest, all, artifacts, details = run) =>
    async (path) =>
      path === 'actions/runs/7'
        ? details
        : path.includes('/artifacts?')
          ? { artifacts }
          : { jobs: path.includes('filter=latest') ? latest : all }

  it('reads each job from the attempt that ran it, not the one that listed it', async () => {
    const plan = job('plan e2e request', 1, 't0')
    const first = job('e2e 1-of-14', 1, 't1', 'failure')
    const second = job('e2e 2-of-14', 1, 't1')
    const retried = job('e2e 1-of-14', 2, 't9')
    const relisted = [plan, second].map((entry) => ({ ...entry, run_attempt: 2 }))
    const evidence = await findRerunEvidence(
      '7',
      env,
      api(
        [...relisted, retried],
        [plan, first, second, ...relisted, retried],
        [
          artifact(1, 'e2e-plan-attempt-1'),
          artifact(2, 'e2e-shard-1-of-14-attempt-1'),
          artifact(3, 'e2e-shard-2-of-14-attempt-1'),
          artifact(4, 'e2e-shard-1-of-14-attempt-2')
        ]
      )
    )
    expect(evidence.artifact_ids.sort()).toEqual([1, 3, 4])
    expect(evidence.jobs.map((job) => job.attempt)).toEqual([1, 1, 2])
  })

  it('discards old host conclusions when Actions executes the planner again', async () => {
    const current = job('plan e2e request', 2, 't2')
    const oldHost = job('ssh on managed quirkyd (Docker 1/2)', 1, 't1')
    const relisted = { ...oldHost, run_attempt: 2 }
    const evidence = await findRerunEvidence(
      '7',
      env,
      api([current, relisted], [current, oldHost, relisted], [artifact(1, 'e2e-plan-attempt-2')])
    )
    expect(evidence.jobs.map(({ name }) => name)).toEqual(['plan e2e request'])
  })

  it('omits expired results, so their specs count as unproven', async () => {
    const jobs = [job('plan e2e request', 1, 't0'), job('changed e2e specs 2/3', 1, 't1')]
    const found = (fields) =>
      findRerunEvidence(
        '7',
        env,
        api(jobs, jobs, [
          artifact(1, 'e2e-plan-attempt-1'),
          artifact(2, 'e2e-changed-lane-2-attempt-1', fields)
        ])
      )
    expect((await found()).artifact_ids).toEqual([1, 2])
    expect((await found({ expired: true })).artifact_ids).toEqual([1])
    expect((await found({ digest: null })).artifact_ids).toEqual([1])
  })

  it.each([
    [{ event: 'pull_request' }],
    [{ status: 'in_progress' }],
    [{ path: '.github/workflows/other.yml' }],
    [{ head_repository: { id: 6 } }],
    [{ repository: { id: 6 }, head_repository: { id: 6 } }]
  ])('refuses a run with %o', async (fields) => {
    const jobs = [job('plan e2e request', 1, 't0')]
    const request = api(jobs, jobs, [artifact(1, 'e2e-plan-attempt-1')], { ...run, ...fields })
    await expect(findRerunEvidence('7', env, request)).rejects.toThrow('not a finished manual')
  })

  it('refuses a run without a record and an ID that is not a number', async () => {
    const jobs = [job('plan e2e request', 1, 't0')]
    await expect(findRerunEvidence('7', env, api(jobs, jobs, []))).rejects.toThrow(
      'no request record'
    )
    await expect(findRerunEvidence('7/../8', env, api([], [], []))).rejects.toThrow(
      'must be the ID'
    )
  })

  it('reads downloads whether or not each artifact has its own directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'e2e-rerun-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    writeFileSync(join(root, 'request.json'), JSON.stringify(fullRecord))
    expect(readRerunEvidence(root)).toEqual({ record: fullRecord, reports: [] })
    mkdirSync(join(root, 'e2e-shard-1-of-2-attempt-1'))
    const folder = join(root, 'e2e-shard-1-of-2-attempt-1')
    writeFileSync(join(folder, 'assignment.json'), JSON.stringify(assignment(1)))
    writeFileSync(join(folder, 'results.json'), 'truncated')
    expect(readRerunEvidence(root).reports).toEqual([
      {
        assignment: assignment(1),
        lane: null,
        discovery: null,
        results: null,
        sourceSha: undefined
      }
    ])
    writeFileSync(join(root, 'request.json'), JSON.stringify({ ...fullRecord, version: 1 }))
    expect(() => readRerunEvidence(root)).toThrow('another format')
  })
})

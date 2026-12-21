import { describe, expect, it } from 'vitest'
import { findPrevious } from './ci-macos-prior.mjs'

const DAY = 24 * 60 * 60 * 1000
const now = Date.parse('2026-01-02T12:00:00Z')
const job = 'real-owner'
const jobName = 'supervision and integration against pinned gateways'
const context = {
  eventName: 'pull_request',
  runId: 500,
  repo: { owner: 'owner', repo: 'repo' },
  payload: {
    repository: { id: 7 },
    pull_request: { number: 42, head: { ref: 'topic', repo: { id: 7 } } }
  }
}
const iso = (time) => new Date(time).toISOString()

const step = (name, fields) => ({ name, status: 'completed', conclusion: 'success', ...fields })
const record = step('Record shadow macOS evidence')
const tests = step('Run tests')
const keep = step('Keep shadow macOS evidence')
const skipped = { conclusion: 'skipped' }

function workflowRun(id, fields) {
  return {
    id,
    workflow_id: 9,
    run_attempt: 1,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    head_branch: 'topic',
    head_sha: `sha-${id}`,
    run_started_at: iso(now - (1000 - id) * 1000),
    repository: { id: 7 },
    head_repository: { id: 7 },
    pull_requests: [{ number: 42 }],
    ...fields
  }
}

function successfulJob(run, fields) {
  return {
    name: jobName,
    run_attempt: run.run_attempt,
    head_sha: run.head_sha,
    status: 'completed',
    conclusion: 'success',
    completed_at: iso(now - 60_000),
    steps: [record, tests, keep],
    ...fields
  }
}

function evidenceArtifact(run, fields) {
  return {
    id: run.id + 1000,
    name: `ci-macos-evidence-${job}-${run.run_attempt}`,
    expired: false,
    workflow_run: {
      id: run.id,
      repository_id: 7,
      head_repository_id: 7,
      head_sha: run.head_sha
    },
    ...fields
  }
}

const inProgress = { status: 'in_progress', conclusion: null }

function api({
  runs = [workflowRun(400)],
  current = workflowRun(500, inProgress),
  jobs,
  artifacts,
  total = {},
  failing
} = {}) {
  const runFor = ({ run_id }) => runs.find((run) => run.id === run_id)
  const listing = (key, items, count = items.length) => ({ total_count: count, [key]: items })
  const endpoints = {
    getWorkflowRun: () => current,
    listWorkflowRuns: () => listing('workflow_runs', [current, ...runs], total.runs),
    listJobsForWorkflowRunAttempt: (params) =>
      listing('jobs', jobs ?? [successfulJob(runFor(params))], total.jobs),
    listWorkflowRunArtifacts: (params) =>
      listing('artifacts', artifacts ?? [evidenceArtifact(runFor(params))], total.artifacts)
  }
  const actions = Object.entries(endpoints).map(([method, data]) => [
    method,
    async (params) => {
      if (failing === method) {
        throw new Error(`${method} unavailable`)
      }
      return { data: data(params) }
    }
  ])
  return { rest: { actions: Object.fromEntries(actions) } }
}

const find = (github, overrides) =>
  findPrevious({ github, context, job, jobName, now, ...overrides })

const prior = (id, attempt = 1) => ({
  artifactId: id + 1000,
  runId: id,
  attempt,
  completedAt: iso(now - 60_000),
  headSha: `sha-${id}`
})

describe('findPrevious', () => {
  it('returns the proof of the latest earlier run of this pull request', async () => {
    const runs = [workflowRun(300), workflowRun(400)]

    expect(await find(api({ runs }))).toEqual(prior(400))
  })

  it('accepts a successful rerun attempt and reads that attempt', async () => {
    const runs = [workflowRun(400, { run_attempt: 3 })]

    expect(await find(api({ runs }))).toEqual(prior(400, 3))
  })

  it.each([
    ['failed', { conclusion: 'failure' }],
    ['cancelled', { conclusion: 'cancelled' }],
    ['skipped', { conclusion: 'skipped' }],
    ['unfinished', inProgress],
    ['numbered with a string attempt', { run_attempt: '1' }],
    ['failed on rerun', { run_attempt: 2, conclusion: 'failure' }],
    ['unassociated with a pull request', { pull_requests: [] }],
    ['for another pull request', { pull_requests: [{ number: 43 }] }]
  ])('lets a later run that is %s overshadow an earlier success', async (_, fields) => {
    const runs = [workflowRun(300), workflowRun(400, fields)]

    expect(await find(api({ runs }))).toBeNull()
  })

  it('lets a failed rerun of an older run overshadow a newer success', async () => {
    const rerun = workflowRun(300, {
      run_attempt: 2,
      conclusion: 'failure',
      run_started_at: iso(now - 30_000)
    })

    expect(await find(api({ runs: [rerun, workflowRun(400)] }))).toBeNull()
  })

  it.each([
    ['manual', { event: 'workflow_dispatch' }],
    ['from a fork', { head_repository: { id: 8 } }],
    ['from another repository', { repository: { id: 8 } }],
    ['from another workflow', { workflow_id: 10 }],
    ['on another branch', { head_branch: 'other' }]
  ])('ignores a later run that is %s', async (_, fields) => {
    const runs = [workflowRun(400), workflowRun(450, fields)]

    expect(await find(api({ runs }))).toEqual(prior(400))
  })

  it('never takes the current run or one queued after it', async () => {
    expect(await find(api({ runs: [workflowRun(600)] }))).toBeNull()
  })

  it('reports nothing when the current run is itself a rerun', async () => {
    const current = workflowRun(500, { ...inProgress, run_attempt: 2 })

    expect(await find(api({ current }))).toBeNull()
  })

  it('refuses fork and non pull request contexts', async () => {
    const fork = structuredClone(context)
    fork.payload.pull_request.head.repo.id = 8

    expect(await find(api(), { context: fork })).toBeNull()
    expect(
      await find(api(), { context: { ...context, eventName: 'workflow_dispatch' } })
    ).toBeNull()
  })

  it.each([
    [DAY, true],
    [DAY + 1, false],
    [0, true],
    [-1, false]
  ])('judges a job completed %i ms ago by its own completion time', async (age, accepted) => {
    const run = workflowRun(400)
    const jobs = [successfulJob(run, { completed_at: iso(now - age) })]

    const result = await find(api({ runs: [run], jobs }))

    expect(result?.completedAt ?? null).toBe(accepted ? iso(now - age) : null)
  })

  it.each([
    ['missing', () => []],
    ['only under another name', (run) => [successfulJob(run, { name: job })]],
    ['duplicated', (run) => [successfulJob(run), successfulJob(run)]],
    ['skipped', (run) => [successfulJob(run, { conclusion: 'skipped' })]],
    ['failed', (run) => [successfulJob(run, { conclusion: 'failure' })]],
    ['unfinished', (run) => [successfulJob(run, { status: 'in_progress' })]],
    ['from another attempt', (run) => [successfulJob(run, { run_attempt: 2 })]],
    ['from another commit', (run) => [successfulJob(run, { head_sha: 'other' })]],
    ['missing its completion time', (run) => [successfulJob(run, { completed_at: null })]]
  ])('requires real job success when the job is %s', async (_, jobs) => {
    const run = workflowRun(400)

    expect(await find(api({ runs: [run], jobs: jobs(run) }))).toBeNull()
  })

  it.each([
    ['unreported', undefined],
    ['never recorded', [tests, keep]],
    ['never kept', [record, tests]],
    ['kept before being recorded', [keep, tests, record]],
    ['empty between recording and keeping', [record, keep]],
    ['not recorded successfully', [{ ...record, ...skipped }, tests, keep]],
    ['not kept successfully', [record, tests, { ...keep, ...skipped }]],
    ['partly skipped', [record, tests, step('More tests', skipped), keep]],
    ['partly failed', [record, { ...tests, conclusion: 'failure' }, keep]],
    ['partly unfinished', [record, { ...tests, ...inProgress }, keep]]
  ])('requires executed tests when the job steps are %s', async (_, steps) => {
    const run = workflowRun(400)
    const jobs = [successfulJob(run, { steps })]

    expect(await find(api({ runs: [run], jobs }))).toBeNull()
  })

  it('ignores skipped steps outside the recorded tests', async () => {
    const run = workflowRun(400)
    const optional = step('Optional', skipped)
    const jobs = [successfulJob(run, { steps: [optional, record, tests, keep, optional] })]

    expect(await find(api({ runs: [run], jobs }))).toEqual(prior(400))
  })

  it.each([
    ['missing', () => []],
    ['numbered with a string id', (run) => [evidenceArtifact(run, { id: '1400' })]],
    ['numbered zero', (run) => [evidenceArtifact(run, { id: 0 })]],
    ['expired', (run) => [evidenceArtifact(run, { expired: true })]],
    ['ambiguous', (run) => [evidenceArtifact(run), evidenceArtifact(run, { id: 1 })]],
    [
      'from another attempt',
      (run) => [evidenceArtifact(run, { name: `ci-macos-evidence-${job}-2` })]
    ],
    ['unattached', (run) => [evidenceArtifact(run, { workflow_run: undefined })]],
    [
      'from another run',
      (run) => {
        const { workflow_run } = evidenceArtifact(workflowRun(1))
        return [evidenceArtifact(run, { workflow_run })]
      }
    ],
    [
      'from another commit',
      (run) => {
        const { workflow_run } = evidenceArtifact({ ...run, head_sha: 'other' })
        return [evidenceArtifact(run, { workflow_run })]
      }
    ]
  ])('requires one usable artifact when it is %s', async (_, artifacts) => {
    const run = workflowRun(400)

    expect(await find(api({ runs: [run], artifacts: artifacts(run) }))).toBeNull()
  })

  it.each(['runs', 'jobs', 'artifacts'])('rejects a truncated %s listing', async (kind) => {
    expect(await find(api({ total: { [kind]: 101 } }))).toBeNull()
  })

  it.each([
    'getWorkflowRun',
    'listWorkflowRuns',
    'listJobsForWorkflowRunAttempt',
    'listWorkflowRunArtifacts'
  ])('reports nothing when %s fails', async (failing) => {
    expect(await find(api({ failing }))).toBeNull()
  })
})

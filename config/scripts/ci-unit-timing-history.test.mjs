import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { balanceFiles } from './ci-shard-assignment.mjs'
import { UNIT_PLAN_VERSION, unitPlanDigest, unitShardMatrix } from './ci-unit-plan-evidence.mjs'
import {
  findUnitTimingArtifact,
  readNightlyUnitTimingRun,
  readUnitTimingArtifact,
  refreshRunIdentity,
  refreshUnitTimingHistory,
  unitTimingArtifactFile
} from './ci-unit-timing-history.mjs'
import { UNIT_TIMING_METRIC } from './ci-unit-timing-import.mjs'

const day = 24 * 60 * 60 * 1000
const now = Date.parse('2026-12-12T12:00:00Z')
const runtime = {
  nodeVersion: '24.23.0',
  bunVersion: '1.4.3',
  vitestVersion: '5.1.0',
  platform: 'linux',
  arch: 'x64'
}
const file = 'src/main/worktree.test.ts'
const added = 'src/main/added.test.ts'
const removed = 'src/main/removed.test.ts'
const occasional = 'src/main/occasionally-present.test.ts'

const run = (age, fields) => ({
  runId: String(1000 - age),
  runAttempt: '1',
  sourceSha: age.toString(16).padStart(40, 'a'),
  createdAt: new Date(now - day * age).toISOString(),
  ...fields
})
const sample = (age, timings, fields) => ({ ...run(age, fields), timings })

function withDirectory(callback) {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-timing-history-'))
  try {
    callback(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function writeJson(directory, fileName, data) {
  writeFileSync(join(directory, fileName), JSON.stringify(data))
}

it('uses medians over the newest five full runs, not missing samples or removed tests', () => {
  let history
  for (const [age, duration] of [
    [5, 300],
    [4, 1000],
    [3, 40],
    [2, 90],
    [1, 60]
  ]) {
    const timings = { [file]: duration, [removed]: 800, ...(age === 1 ? { [occasional]: 11 } : {}) }
    history = refreshUnitTimingHistory(sample(age, timings), history, runtime, now).history
  }
  const current = sample(0, { [file]: 70, [added]: 17, [occasional]: 30 })
  const refreshed = refreshUnitTimingHistory(current, history, runtime, now)
  expect(refreshed.history.runs.map(({ runId }) => runId)).toEqual([
    '1000',
    '999',
    '998',
    '997',
    '996'
  ])
  expect(refreshed.weights).toMatchObject({ runId: current.runId, sampleCount: 5, overheadMs: 0 })
  expect(refreshed.weights.timings).toEqual({ [file]: 70, [added]: 17, [occasional]: 20.5 })
})

it('drops expired samples without losing newer history', () => {
  const old = refreshUnitTimingHistory(sample(15, { [file]: 900 }), null, runtime, now - 15 * day)
  const previous = refreshUnitTimingHistory(
    sample(1, { [file]: 10 }),
    old.history,
    runtime,
    now - day
  )
  expect(previous.weights.sampleCount).toBe(2)
  withDirectory((directory) => {
    writeJson(directory, unitTimingArtifactFile('weights'), previous.weights)
    expect(readUnitTimingArtifact(directory, 'weights', run(1), runtime, now)).toBeNull()
  })
  const { weights } = refreshUnitTimingHistory(
    sample(0, { [file]: 20 }),
    previous.history,
    runtime,
    now
  )
  expect(weights.sampleCount).toBe(2)
  expect(weights.timings[file]).toBe(15)
  expect(() => refreshUnitTimingHistory(sample(15, { [file]: 5 }), null, runtime, now)).toThrow(
    'stale'
  )
})

it('restores only valid weights for the authenticated run and exact unit runtime', () => {
  withDirectory((directory) => {
    const anchor = run(1)
    const { weights } = refreshUnitTimingHistory(
      { ...anchor, timings: { [file]: 23 } },
      null,
      runtime,
      now
    )
    const name = unitTimingArtifactFile('weights')
    writeJson(directory, name, weights)
    expect(
      readUnitTimingArtifact(directory, 'weights', anchor, runtime, now)?.data.timings
    ).toEqual({ [file]: 23 })
    expect(
      readUnitTimingArtifact(directory, 'weights', anchor, { ...runtime, arch: 'arm64' }, now)
    ).toBeNull()
    expect(readUnitTimingArtifact(directory, 'weights', anchor, runtime, now + 14 * day)).toBeNull()
    for (const change of [
      { sourceSha: 'b'.repeat(40) },
      { runId: '42' },
      { runAttempt: '2' },
      { createdAt: run(2).createdAt },
      { nodeVersion: '26.6.0' },
      { bunVersion: '1.4.2' },
      { vitestVersion: '5.0.0' },
      { metric: 'assertion-duration-v1' },
      { overheadMs: 22 },
      { sampleCount: 6 },
      { timings: { [file]: -1 } },
      { timings: { [file]: '200' } },
      { timings: { '../outside.test.ts': 200 } },
      { timings: [200] }
    ]) {
      writeJson(directory, name, { ...weights, ...change })
      expect(readUnitTimingArtifact(directory, 'weights', anchor, runtime, now)).toBeNull()
    }
  })
})

it('rejects a history with duplicated or reordered runs before it can skew the next median', () => {
  withDirectory((directory) => {
    const anchor = run(1)
    const older = refreshUnitTimingHistory(sample(2, { [file]: 14 }), null, runtime, now).history
    const { history } = refreshUnitTimingHistory(
      { ...anchor, timings: { [file]: 23 } },
      older,
      runtime,
      now
    )
    const name = unitTimingArtifactFile('history')
    writeJson(directory, name, history)
    expect(readUnitTimingArtifact(directory, 'history', anchor, runtime, now)?.data.runs).toEqual(
      history.runs
    )
    const [latest, previous] = history.runs
    for (const runs of [
      [previous, latest],
      [latest, { ...previous, runId: latest.runId }],
      [latest, { ...previous, createdAt: run(0).createdAt }]
    ]) {
      writeJson(directory, name, { ...history, runs })
      expect(readUnitTimingArtifact(directory, 'history', anchor, runtime, now)).toBeNull()
    }
  })
})

const repo = { owner: 'test-org', repo: 'test-repo' }
const repositoryId = 12

function apiRun(provenance, fields) {
  return {
    repository: { id: repositoryId },
    head_repository: { id: repositoryId },
    path: '.github/workflows/unit-plan.yml',
    event: 'schedule',
    head_branch: 'main',
    status: 'completed',
    conclusion: 'success',
    id: Number(provenance.runId),
    run_attempt: Number(provenance.runAttempt),
    head_sha: provenance.sourceSha,
    created_at: provenance.createdAt,
    ...fields
  }
}

function apiArtifact(origin, fields) {
  return {
    id: origin.id + 200,
    name: `unit-weights-v1-attempt-${origin.run_attempt}`,
    expired: false,
    size_in_bytes: 200,
    digest: `sha256:${'a'.repeat(64)}`,
    workflow_run: {
      id: origin.id,
      repository_id: origin.repository.id,
      head_repository_id: origin.head_repository.id,
      head_branch: origin.head_branch,
      head_sha: origin.head_sha
    },
    ...fields
  }
}

it('selects the exact artifact of a recent successful scheduled main attempt only', async () => {
  const trusted = run(10)
  const valid = apiRun(trusted)
  const runs = [
    apiRun(run(1), { event: 'workflow_dispatch' }),
    apiRun(run(2), { head_branch: 'unit-experiment' }),
    apiRun(run(3), { head_repository: { id: 13 } }),
    apiRun(run(4), { path: '.github/workflows/pr.yml' }),
    apiRun(run(5), { conclusion: 'failure' }),
    apiRun(run(6, { runAttempt: '2' })),
    apiRun(run(7)),
    apiRun(run(8)),
    apiRun(run(9)),
    valid,
    apiRun(run(15))
  ]
  const actions = {
    listWorkflowRuns: async () => ({ data: { workflow_runs: runs } }),
    listWorkflowRunArtifacts: async ({ run_id }) => {
      const origin = runs.find((candidate) => candidate.id === run_id)
      const rejected = {
        994: { name: 'unit-weights-v1-attempt-1' },
        993: { expired: true },
        992: { workflow_run: { ...apiArtifact(origin).workflow_run, id: 42 } },
        991: { digest: null }
      }
      return { data: { artifacts: [apiArtifact(origin, rejected[run_id])] } }
    }
  }
  expect(await findUnitTimingArtifact(actions, repo, repositoryId, 'weights', { now })).toEqual({
    artifactId: valid.id + 200,
    run: trusted
  })
  expect(
    await findUnitTimingArtifact(actions, repo, repositoryId, 'weights', { current: trusted, now })
  ).toBeNull()
})

it('validates the current GitHub run and attempt before refreshing', () => {
  const current = run(0, { runAttempt: '2' })
  const env = {
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_SHA: current.sourceSha,
    GITHUB_RUN_ID: current.runId,
    GITHUB_RUN_ATTEMPT: current.runAttempt
  }
  const live = apiRun(current, { status: 'in_progress', conclusion: null })
  expect(refreshRunIdentity(live, repositoryId, env, now)).toEqual(current)
  expect(() => refreshRunIdentity({ ...live, run_attempt: 1 }, repositoryId, env, now)).toThrow(
    'this scheduled main run'
  )
  expect(() =>
    refreshRunIdentity(live, repositoryId, { ...env, GITHUB_REF: 'refs/heads/fork' }, now)
  ).toThrow('this scheduled main run')
})

function writeShardReports(directory, current, { omitLast = false, mutateFirst = () => {} } = {}) {
  const files = [file, added]
  const count = 2
  const baselineSha256 = 'b'.repeat(64)
  const assignment = balanceFiles(files, count, {})
  const planBytes = JSON.stringify({
    ...current,
    version: UNIT_PLAN_VERSION,
    runAttempt: '1',
    baseSha: null,
    baselineSha256,
    mode: 'full',
    selectionAvailable: false,
    workflowPaths: [],
    workflowContracts: [],
    files,
    candidateFiles: files,
    executionFiles: files,
    shards: unitShardMatrix(count)
  })
  const planSha256 = unitPlanDigest(planBytes)
  for (let i = 0; i < count - Number(omitLast); i++) {
    const index = i + 1
    const manifest = {
      ...current,
      ...assignment,
      baselineSha256,
      baseSha: null,
      planSha256,
      selectedShard: index,
      selectionMode: 'full'
    }
    const [testFile] = assignment.shards[i].files
    const timing = {
      ...current,
      ...runtime,
      metric: UNIT_TIMING_METRIC,
      selectionMode: 'full',
      shard: { index, count },
      status: 'passed',
      unhandledErrors: 0,
      results: { [testFile]: 'passed' },
      timings: { [testFile]: 100 }
    }
    if (i === 0) {
      mutateFirst(timing, manifest)
    }
    const path = omitLast
      ? directory
      : join(
          directory,
          `reference-unit-shard-node-${runtime.nodeVersion}-${index}-attempt-${current.runAttempt}`
        )
    if (!omitLast) {
      mkdirSync(path)
    }
    writeJson(path, 'unit-assignment.json', manifest)
    writeJson(path, 'unit-discovery.json', { ...current, files })
    writeJson(path, 'unit-timings.json', timing)
    writeFileSync(join(path, 'unit-selection.json'), planBytes)
  }
}

it('accepts complete nightly reports, including an all-shards rerun of a pinned plan', () => {
  withDirectory((directory) => {
    const current = run(0, { runAttempt: '2' })
    writeShardReports(directory, current)
    expect(readNightlyUnitTimingRun(directory, current, runtime)?.timings).toEqual({
      [file]: 100,
      [added]: 100
    })
  })
})

it('skips valid partial retries but rejects incomplete initial or invalid retry evidence', () => {
  withDirectory((directory) => {
    const initial = run(0)
    writeShardReports(directory, initial, { omitLast: true })
    expect(() => readNightlyUnitTimingRun(directory, initial, runtime)).toThrow(
      'complete unit shard set'
    )
  })
  withDirectory((directory) => {
    const retry = run(0, { runAttempt: '2' })
    writeShardReports(directory, retry, { omitLast: true })
    expect(readNightlyUnitTimingRun(directory, retry, runtime)).toBeNull()
  })
  withDirectory((directory) => {
    const retry = run(0, { runAttempt: '2' })
    writeShardReports(directory, retry, {
      omitLast: true,
      mutateFirst: (_, manifest) => {
        manifest.planSha256 = 'a'.repeat(64)
      }
    })
    expect(() => readNightlyUnitTimingRun(directory, retry, runtime)).toThrow('full plan')
  })
})

it('cannot refresh from full-count artifacts with partial coverage or mixed attempts', () => {
  const current = run(0, { runAttempt: '2' })
  withDirectory((directory) => {
    writeShardReports(directory, current, {
      mutateFirst: (timing) => {
        timing.timings = { [removed]: 100 }
      }
    })
    expect(() => readNightlyUnitTimingRun(directory, current, runtime)).toThrow('full plan')
  })
  withDirectory((directory) => {
    writeShardReports(directory, current, {
      mutateFirst: (timing) => {
        timing.runAttempt = '1'
      }
    })
    expect(() => readNightlyUnitTimingRun(directory, current, runtime)).toThrow('successful full')
  })
})

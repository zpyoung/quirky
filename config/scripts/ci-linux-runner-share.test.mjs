import { expect, it } from 'vitest'
import {
  PR_RESERVE_SLOTS,
  UNIT_SHARDS_PLANNED_MARKER,
  fairRunnerShare,
  measureLinuxRunnerShare,
  prioritizedRunnerShare
} from './ci-linux-runner-share.mjs'

const job = (name, status = 'queued', label = 'ubuntu-latest') => ({
  name,
  status,
  labels: [label]
})

function api(runs) {
  return async (path) => {
    const match = /^actions\/runs\/(\d+)\/jobs/.exec(path)
    if (match) {
      return { jobs: runs.find((run) => run.id === Number(match[1])).jobs }
    }
    const status = /status=(\w+)/.exec(path)[1]
    const selected = runs.filter((run) => run.status === status)
    return { total_count: selected.length, workflow_runs: selected }
  }
}

const run = (id, jobs, fields = {}) => ({
  id,
  status: 'in_progress',
  event: 'pull_request',
  head_sha: `sha-${id}`,
  path: '.github/workflows/mobile.yml',
  jobs,
  ...fields
})

it('leaves small workloads whole and splits the rest evenly', () => {
  expect(fairRunnerShare([], 40)).toBe(40)
  expect(fairRunnerShare([4], 40)).toBe(36)
  expect(fairRunnerShare([60], 40)).toBe(20)
  expect(fairRunnerShare([60, 60, 60], 40)).toBe(10)
  expect(fairRunnerShare([4, 60], 40)).toBe(18)
  expect(fairRunnerShare(Array(100).fill(60), 40)).toBe(1)
  // A limit already shrunk by running macOS jobs, down to nothing left.
  expect(fairRunnerShare([60], 35)).toBe(17)
  expect(fairRunnerShare([], 0)).toBe(1)
  expect(fairRunnerShare([5], 0)).toBe(1)
})

it('counts unfinished Linux jobs by PR revision and manual run, without its own Linux demand', async () => {
  const share = await measureLinuxRunnerShare({
    env: { GITHUB_RUN_ID: '1' },
    request: api([
      run(1, [
        ...Array.from({ length: 30 }, () => job('own run')),
        job('own darwin', 'in_progress', 'macos-15'),
        job('own darwin again', 'in_progress', 'macos-15'),
        job('own darwin queued', 'queued', 'macos-15')
      ]),
      run(
        2,
        [
          ...Array.from({ length: 30 }, () => job('own revision')),
          job('sibling darwin', 'in_progress', 'macos-15')
        ],
        { head_sha: 'mine' }
      ),
      run(
        3,
        [
          job('a'),
          job('b', 'in_progress'),
          job('done', 'completed'),
          job('other darwin', 'in_progress', 'macos-15'),
          job('other darwin again', 'in_progress', 'macos-15')
        ],
        { head_sha: 'other' }
      ),
      run(
        4,
        [
          job('c'),
          job('mac queued', 'queued', 'macos-15'),
          job('mac done', 'completed', 'macos-15')
        ],
        { head_sha: 'other', status: 'queued' }
      ),
      run(5, [job('e2e 1-of-14')], { event: 'workflow_dispatch', head_sha: 'other' })
    ])
  })
  // The same-head sibling is a separate planner, so its 30 jobs stay a competing workload
  // instead of free capacity this run could also claim.
  expect(share.workloads).toEqual({ 'pr:mine': 30, 'pr:other': 3, 'run:5': 1 })
  // Running macOS jobs hold slots: own run, same-head sibling and others. Queued ones do not.
  expect(share.macRunning).toBe(5)
  expect(share.effectiveLimit).toBe(35)
  expect(share.limit).toBe(40)
  expect(share.complete).toBe(true)
  // PR caller: fair against the other PRs only; the queued advisory job does not shrink it.
  expect(share.priority).toBe('pr')
  expect(share.slots).toBe(16)
})

it('reserves unit shards only for a marked preflight that has not completed', async () => {
  const measure = (name, status) =>
    measureLinuxRunnerShare({
      env: {},
      request: api([
        run(7, [job(name, status), job('verify')], { path: '.github/workflows/pr.yml' })
      ])
    })
  const marked = `static analysis and typecheck ${UNIT_SHARDS_PLANNED_MARKER}`
  expect((await measure(marked, 'in_progress')).workloads).toEqual({ 'pr:sha-7': 16 })
  expect((await measure(marked, 'queued')).workloads).toEqual({ 'pr:sha-7': 16 })
  // Routing that skips unit shards (mobile CI tools, docs-only) renders no marker.
  expect((await measure('static analysis and typecheck', 'in_progress')).workloads).toEqual({
    'pr:sha-7': 2
  })
  expect((await measure(marked, 'completed')).workloads).toEqual({ 'pr:sha-7': 1 })
})

it('inspects its own run first under contention and falls back to one slot', async () => {
  const lights = Array.from({ length: 25 }, (_, index) => run(index + 1, [job('small')]))
  const ownRun = run(99, [job('own darwin', 'in_progress', 'macos-15'), job('own plan')], {
    head_sha: 'mine'
  })
  const requested = []
  const base = api([...lights, ownRun])
  const share = await measureLinuxRunnerShare({
    env: { GITHUB_RUN_ID: '99' },
    request: (path) => {
      requested.push(path)
      return base(path)
    }
  })
  expect(requested).toHaveLength(22)
  expect(share.complete).toBe(false)
  expect(share.macRunning).toBe(1)
  // Inspected lights alone would fair-share well above one; cut-short sampling must not.
  expect(share.slots).toBe(1)
})

it('counts the heaviest runs within the request bound when there are too many to inspect', async () => {
  const light = Array.from({ length: 90 }, (_, index) => run(index + 1, [job('small')]))
  const heavy = Array.from({ length: 4 }, (_, index) =>
    run(
      index + 101,
      Array.from({ length: 30 }, () => job('test')),
      index % 2 ? { event: 'workflow_dispatch' } : { path: '.github/workflows/pr.yml@refs/pull/1' }
    )
  )
  const request = api([...light, ...heavy])
  const requested = []
  const share = await measureLinuxRunnerShare({
    env: {},
    request: (path) => {
      requested.push(path)
      return request(path)
    }
  })
  expect(requested).toHaveLength(22)
  expect(share.complete).toBe(false)
  expect(share.workloads).toMatchObject({
    'pr:sha-101': 30,
    'run:102': 30,
    'pr:sha-103': 30,
    'run:104': 30
  })
  // No own run and no PR event: advisory callers get nothing from incomplete sampling.
  expect(share.priority).toBe('advisory')
  expect(share.slots).toBe(0)
})

it('gives PR planners priority and advisory planners only the PR-reserved remainder', () => {
  const workload = (demand, running = 0) => ({ demand, running })
  // Running advisory jobs hold slots; queued ones are not represented here and yield.
  expect(
    prioritizedRunnerShare({
      priority: 'pr',
      prWorkloads: [workload(60)],
      advisoryWorkloads: [workload(16, 16)],
      limit: 40
    })
  ).toMatchObject({ slots: 12 })
  // No PR active: still reserve one imminent PR fanout.
  expect(
    prioritizedRunnerShare({
      priority: 'advisory',
      prWorkloads: [],
      advisoryWorkloads: [],
      limit: 40
    })
  ).toMatchObject({ slots: 40 - PR_RESERVE_SLOTS, reservedForPrs: PR_RESERVE_SLOTS })
  // Active PR demand reserves in full, then advisory planners split the remainder.
  expect(
    prioritizedRunnerShare({
      priority: 'advisory',
      prWorkloads: [workload(30)],
      advisoryWorkloads: [workload(16)],
      limit: 40
    })
  ).toMatchObject({ slots: 5, reservedForPrs: 30 })
  // PRs holding the whole pool leave an advisory planner with nothing to claim.
  expect(
    prioritizedRunnerShare({
      priority: 'advisory',
      prWorkloads: [workload(20), workload(20)],
      advisoryWorkloads: [],
      limit: 40
    }).slots
  ).toBe(0)
  // Concurrent advisory planners each see the others planned demand, so grants sum bounded.
  const grant = () =>
    prioritizedRunnerShare({
      priority: 'advisory',
      prWorkloads: [],
      advisoryWorkloads: [workload(16), workload(16)],
      limit: 40
    }).slots
  expect(grant() * 3).toBeLessThanOrEqual(40 - PR_RESERVE_SLOTS)
})

it('counts a peer PR preflight planned fanout and a peer manual E2E suite before shards exist', async () => {
  const marked = `static analysis and typecheck ${UNIT_SHARDS_PLANNED_MARKER}`
  const prShare = await measureLinuxRunnerShare({
    env: { GITHUB_RUN_ID: '1' },
    request: api([
      run(1, [job(marked, 'in_progress')], { path: '.github/workflows/pr.yml' }),
      run(2, [job(marked, 'in_progress'), job('verify')], {
        path: '.github/workflows/pr.yml'
      })
    ])
  })
  expect(prShare.priority).toBe('pr')
  expect(prShare.workloads).toEqual({ 'pr:sha-2': 16 })
  expect(prShare.slots).toBe(24)

  const manualShare = await measureLinuxRunnerShare({
    env: { GITHUB_RUN_ID: '1' },
    request: api([
      run(1, [job('plan e2e request', 'in_progress')], {
        event: 'workflow_dispatch',
        path: '.github/workflows/e2e.yml'
      }),
      run(
        2,
        Array.from({ length: 14 }, () => job('unit shard'))
      ),
      run(3, [job('plan e2e request', 'in_progress'), job('build e2e app')], {
        event: 'workflow_dispatch',
        path: '.github/workflows/e2e.yml'
      })
    ])
  })
  expect(manualShare.priority).toBe('advisory')
  expect(manualShare.workloads).toEqual({ 'pr:sha-2': 14, 'run:3': 18 })
  expect(manualShare.reservedForPrs).toBe(14)
  expect(manualShare.slots).toBe(13)
})

it('fails when a request fails, so callers keep their fixed default', async () => {
  await expect(
    measureLinuxRunnerShare({
      env: {},
      request: async () => {
        throw new Error('Actions API: 403')
      }
    })
  ).rejects.toThrow('403')
})

import { expect, it } from 'vitest'
import { fairRunnerShare, measureLinuxRunnerShare } from './ci-linux-runner-share.mjs'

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
})

it('counts unfinished Linux jobs by PR revision and manual run, without its own', async () => {
  const share = await measureLinuxRunnerShare({
    env: { GITHUB_RUN_ID: '1', QUIRKY_HEAD_SHA: 'mine' },
    request: api([
      run(
        1,
        Array.from({ length: 30 }, () => job('own run'))
      ),
      run(
        2,
        Array.from({ length: 30 }, () => job('own revision')),
        { head_sha: 'mine' }
      ),
      run(3, [job('a'), job('b', 'in_progress'), job('done', 'completed')], { head_sha: 'other' }),
      run(4, [job('c'), job('mac', 'queued', 'macos-15')], { head_sha: 'other', status: 'queued' }),
      run(5, [job('e2e 1-of-14')], { event: 'workflow_dispatch', head_sha: 'other' })
    ])
  })
  expect(share.workloads).toEqual({ 'pr:other': 3, 'run:5': 1 })
  expect(share.slots).toBe(36)
})

it('expects unit shards from a PR that is still in preflight', async () => {
  const measure = (status) =>
    measureLinuxRunnerShare({
      env: {},
      request: api([
        run(7, [job('static analysis and typecheck', status), job('verify')], {
          path: '.github/workflows/pr.yml'
        })
      ])
    })
  expect((await measure('in_progress')).workloads).toEqual({ 'pr:sha-7': 16 })
  expect((await measure('completed')).workloads).toEqual({ 'pr:sha-7': 1 })
})

it('counts the heaviest runs when there are too many to inspect', async () => {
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
  expect(requested).toHaveLength(2 + 80)
  expect(share.complete).toBe(false)
  expect(share.workloads).toMatchObject({
    'pr:sha-101': 30,
    'run:102': 30,
    'pr:sha-103': 30,
    'run:104': 30
  })
  expect(share.slots).toBe(1)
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

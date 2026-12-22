import { expect, it } from 'vitest'
import {
  findIdenticalRequest,
  findReusableBuild,
  fullSuiteParallelism,
  planChangedLanes,
  planE2eRequest
} from './ci-e2e-request.mjs'

const sourceSha = 'a'.repeat(40)
const specs = ['a', 'b', 'c', 'd'].map((name) => `tests/e2e/${name}.spec.ts`)
const minutes = (value) => Object.fromEntries(specs.map((spec) => [spec, value * 60_000]))
const manual = {
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_ACTOR: 'agent',
  REQUESTED_REF: 'feature',
  DEFAULT_BRANCH: 'main',
  MANAGED_SSH_SHARDS: 'auto',
  TEST_FILES_JSON: JSON.stringify(specs)
}
const plan = (env = {}, source = {}) =>
  planE2eRequest(
    { ...manual, ...env },
    { sourceSha, workflowBytes: 'e2e', timings: minutes(1), ...source }
  )

it('splits long requests without losing or repeating a spec', () => {
  expect(planChangedLanes(specs, minutes(1))).toEqual([{ index: 1, count: 1, specs, repeat: 1 }])
  const lanes = planChangedLanes(specs, minutes(9))
  expect(lanes).toHaveLength(4)
  expect(lanes.flatMap((lane) => lane.specs).sort()).toEqual(specs)
  expect(planChangedLanes([], minutes(1))).toEqual([])
})

it.each([
  [9, 3],
  [20, 6],
  [2, 1]
])('runs every spec exactly %i times across %i lanes', (repeat, count) => {
  const lanes = planChangedLanes(specs.slice(0, 1), minutes(3.1), repeat)
  expect(lanes).toHaveLength(count)
  expect(lanes.every((lane) => lane.specs.length === 1)).toBe(true)
  expect(lanes.reduce((sum, lane) => sum + lane.repeat, 0)).toBe(repeat)
})

it('keeps dedicated specs out of the changed lanes and sizes their SSH shards', () => {
  const ssh = 'tests/e2e/ssh-quirkyd-idle-exit.spec.ts'
  const mixed = plan({ TEST_FILES_JSON: JSON.stringify([ssh, specs[0]]) })
  expect(mixed.lanes[0].specs).toEqual([specs[0]])
  expect(mixed.managed_ssh_shards).toEqual(['1/1'])
  expect(plan({ TEST_FILES_JSON: JSON.stringify([ssh]) }).lanes).toEqual([])
  expect(plan({ TEST_FILES_JSON: '' })).toMatchObject({
    lanes: [],
    needs_build: true,
    managed_ssh_shards: ['1/2', '2/2']
  })
})

it('identifies equal requests and separates anything that changes the evidence', () => {
  const base = plan()
  expect(plan({ TEST_FILES_JSON: JSON.stringify(specs.toReversed()) }).request_key).toBe(
    base.request_key
  )
  for (const [env, source] of [
    [{ TEST_FILES_JSON: JSON.stringify(specs.slice(1)) }],
    [{ REPEAT_EACH: '3' }],
    [{ LAYOUT_OWNER: 'main' }],
    [{ PROFILE_MOBILE_WEB: 'true' }],
    [{ MANAGED_SSH_SHARDS: '["1/1"]' }],
    [{}, { sourceSha: 'b'.repeat(40) }],
    [{}, { workflowBytes: 'changed' }]
  ]) {
    expect(plan(env, source).request_key, JSON.stringify([env, source])).not.toBe(base.request_key)
  }
  expect(plan({ REPEAT_EACH: '3' }).build_key).toBe(base.build_key)
  expect(plan({ LAYOUT_OWNER: 'main' }).build_key).not.toBe(base.build_key)
})

it('replaces only an older request for the same feature branch', () => {
  const older = plan({}, { sourceSha: 'b'.repeat(40) })
  expect(older.supersede_key).toBe(plan().supersede_key)
  expect(plan({ REQUESTED_REF: 'refs/heads/feature' }).supersede_key).toBe(older.supersede_key)
  expect(plan({ REQUESTED_REF: 'other' }).supersede_key).not.toBe(older.supersede_key)
  expect(plan({ TEST_FILES_JSON: '' }).supersede_key).not.toBe(older.supersede_key)
  for (const ref of [sourceSha, 'refs/heads/main', 'main', 'refs/tags/v2026.1.1']) {
    expect(plan({ REQUESTED_REF: ref }).supersede_key, ref).toBe('')
  }
})

it.each([
  { GITHUB_EVENT_NAME: 'pull_request' },
  { CALLED_WORKFLOW: 'true' },
  { REQUESTED_REF: 'refs/tags/v2026.1.1' },
  { GITHUB_ACTOR: 'github-actions[bot]' }
])('never shares builds or results with PR, called or release runs: %o', (env) => {
  expect(plan(env)).toMatchObject({ build_key: '', request_key: '', supersede_key: '' })
})

it.each([
  { TEST_FILES_JSON: 'not json' },
  { TEST_FILES_JSON: '[]' },
  { REPEAT_EACH: '0' },
  { REPEAT_EACH: '21' },
  { REPEAT_EACH: 'x' },
  { REPEAT_EACH: '2', TEST_FILES_JSON: '' }
])('rejects %o before any build', (env) => {
  expect(() => plan(env)).toThrow()
})

it('gives a background suite at most half of a fair share', () => {
  expect([40, 28, 20, 10, 1].map(fullSuiteParallelism)).toEqual([14, 14, 10, 5, 4])
})

const env = { GITHUB_REPOSITORY_ID: '5', GITHUB_RUN_ID: '99' }
const now = Date.parse('2026-12-22T00:00:00Z')
const trusted = {
  id: 7,
  event: 'workflow_dispatch',
  path: '.github/workflows/e2e.yml@refs/heads/main',
  status: 'completed',
  conclusion: 'success'
}
const artifact = (name, fields = {}) => ({
  id: 50,
  name,
  expired: false,
  expires_at: '2026-12-22T20:00:00Z',
  digest: `sha256:${'c'.repeat(64)}`,
  workflow_run: { id: 7, repository_id: 5, head_repository_id: 5 },
  ...fields
})
const api =
  (item, run = trusted, build = 'success') =>
  async (path) => {
    if (path.startsWith('actions/artifacts')) {
      return { artifacts: [item] }
    }
    return path.includes('/jobs') ? { jobs: [{ name: 'build e2e app', conclusion: build }] } : run
  }

it('reuses only a complete, unexpired build from this repository’s own manual runs', async () => {
  const find = (item, run, build) => findReusableBuild('key', env, api(item, run, build), now)
  const name = 'e2e-build-key'
  expect(await find(artifact(name))).toEqual({ artifactId: 50, runId: 7 })
  for (const refused of [
    [artifact('e2e-build-other')],
    [artifact(name, { expired: true })],
    [artifact(name, { expires_at: '2026-12-22T02:00:00Z' })],
    [artifact(name, { digest: undefined })],
    [artifact(name, { workflow_run: { id: 7, repository_id: 5, head_repository_id: 6 } })],
    [artifact(name), { ...trusted, event: 'pull_request' }],
    [artifact(name), { ...trusted, path: '.github/workflows/other.yml' }],
    [artifact(name), trusted, 'failure']
  ]) {
    expect(await find(...refused), JSON.stringify(refused)).toBeNull()
  }
  expect(await findReusableBuild('', env, api(artifact(name)), now)).toBeNull()
})

it('stops only for an earlier identical request that runs or passed', async () => {
  const claim = { id: 60, created_at: '2026-12-22T12:38:56Z' }
  const find = (item, run) => {
    const list = api({ created_at: '2026-12-22T12:38:34Z', ...item }, run)
    return findIdenticalRequest('key', '60', env, async (path) =>
      path === 'actions/artifacts/60' ? claim : list(path)
    )
  }
  const name = 'e2e-request-key'
  const running = { ...trusted, status: 'in_progress', conclusion: null }
  expect((await find(artifact(name), running)).id).toBe(7)
  expect((await find(artifact(name))).id).toBe(7)
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    expect(await find(artifact(name), { ...trusted, conclusion }), conclusion).toBeNull()
  }
  expect((await find(artifact(name, { id: 61 }), running)).id).toBe(7)
  const { created_at } = claim
  expect((await find(artifact(name, { id: 59, created_at }), running)).id).toBe(7)
  expect(await find(artifact(name, { id: 61, created_at }), running)).toBeNull()
  expect(
    await find(artifact(name, { id: 59, created_at: '2026-12-22T12:39:00Z' }), running)
  ).toBeNull()
  expect(
    await find(
      artifact(name, { workflow_run: { id: 99, repository_id: 5, head_repository_id: 5 } }),
      running
    )
  ).toBeNull()
})

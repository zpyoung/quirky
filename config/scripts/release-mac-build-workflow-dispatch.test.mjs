import { describe, expect, it, vi } from 'vitest'
import { assertReleaseCutParentActive } from './assert-release-cut-parent-active.mjs'
import {
  readReleaseMacBuildWorkflowOptions,
  runReleaseMacBuildWorkflow
} from './run-release-mac-build-workflow.mjs'

const start = Date.parse('2026-12-16T03:00:00Z')
const apiRoot = '/repos/zpyoung/quirky/actions'
const workflowPath = `${apiRoot}/workflows/release-mac-build.yml`
const bot = { login: 'github-actions[bot]' }
const options = {
  ...readReleaseMacBuildWorkflowOptions({
    GITHUB_REPOSITORY: 'zpyoung/quirky',
    GITHUB_TOKEN: 'test-token',
    GITHUB_RUN_ID: '777',
    GITHUB_RUN_ATTEMPT: '1',
    RELEASE_MAC_BUILD_REF: 'main',
    RELEASE_MAC_BUILD_CANDIDATE_SHA: 'c'.repeat(40),
    RELEASE_MAC_BUILD_TAG: 'v2026.1216.0'
  }),
  apiBaseUrl: 'https://api.github.test'
}
const child = {
  id: 123,
  run_attempt: 1,
  actor: bot,
  triggering_actor: bot,
  head_sha: 'a'.repeat(40),
  head_branch: 'main',
  path: '.github/workflows/release-mac-build.yml',
  event: 'workflow_dispatch',
  display_title: 'Mac release build v2026.1216.0 (777)',
  updated_at: '2026-12-16T05:40:00Z',
  status: 'completed',
  conclusion: 'success'
}
const activeChild = { ...child, status: 'in_progress', conclusion: null }

function api(...responses) {
  const requests = []
  const fetch = vi.fn(async (url, init) => {
    const { method, body, headers, signal } = init
    const path = new URL(url).pathname
    requests.push({
      method,
      path,
      inputs: body == null ? undefined : JSON.parse(body).inputs,
      headers,
      signal
    })
    const next = responses.shift()
    if (!next) {
      throw new Error(`Unexpected request ${method} ${path}`)
    }
    const [status, data] = next
    return new Response(data == null ? null : JSON.stringify(data), { status })
  })
  return { fetch, requests }
}

const noEarlierRuns = [200, { workflow_runs: [] }]
const directDispatch = [200, { workflow_run_id: child.id }]
const childPath = `${apiRoot}/runs/${child.id}`

function run(remote, overrides = {}, deps = {}) {
  return runReleaseMacBuildWorkflow(
    { ...options, ...overrides },
    { fetch: remote.fetch, now: () => start, pause: vi.fn(), ...deps }
  )
}

function requestsAt(remote) {
  return remote.requests.map(({ method, path }) => `${method} ${path}`)
}

describe('isolated macOS release build', () => {
  it('accepts the exact first attempt after pending approval without dispatching or waiting twice', async () => {
    const remote = api(
      noEarlierRuns,
      directDispatch,
      [404, { message: 'Not Found' }],
      [200, { ...activeChild, display_title: 'Release macOS Build', run_attempt: 0 }],
      [200, { ...activeChild, status: 'waiting' }],
      [200, child]
    )
    const javascriptSourceSha = 'c'.repeat(40)
    const pause = vi.fn()
    await expect(run(remote, { javascriptSourceSha }, { pause })).resolves.toMatchObject({
      id: child.id,
      conclusion: 'success'
    })
    expect(requestsAt(remote)).toEqual([
      `GET ${workflowPath}/runs`,
      `POST ${workflowPath}/dispatches`,
      ...Array(4).fill(`GET ${childPath}`)
    ])
    expect(remote.requests[1].headers['X-GitHub-Api-Version']).toBe('2026-03-10')
    expect(remote.requests[1].inputs).toEqual({
      tag: options.tag,
      release_run_id: '777',
      release_run_attempt: '1',
      candidate_sha: options.candidateSha,
      javascript_source_sha: javascriptSourceSha
    })
    expect(pause.mock.calls).toEqual([[5_000], [5_000], [30_000]])
  })

  it('a parent rerun replaces only its own live signing runs and dispatches a fresh first attempt', async () => {
    const remote = api(
      [
        200,
        {
          workflow_runs: [
            { ...activeChild, id: 110, status: 'queued' },
            { ...activeChild, id: 111, run_attempt: 2 },
            { ...child, id: 112 },
            { ...activeChild, id: 113, display_title: 'Mac release build v2026.1216.0 (778)' },
            { ...activeChild, id: 114, actor: { login: 'operator' } },
            { ...activeChild, id: 115, head_branch: 'branch-with-the-same-title' },
            { ...activeChild, id: 116, path: '.github/workflows/another.yml' }
          ]
        }
      ],
      [202, {}],
      [409, { message: 'Already completed' }],
      directDispatch,
      [200, child]
    )
    await expect(run(remote, { releaseRunAttempt: '2' })).resolves.toMatchObject({ id: child.id })
    expect(requestsAt(remote)).toEqual([
      `GET ${workflowPath}/runs`,
      `POST ${apiRoot}/runs/110/cancel`,
      `POST ${apiRoot}/runs/111/cancel`,
      `POST ${workflowPath}/dispatches`,
      `GET ${childPath}`
    ])
    expect(remote.requests[3].inputs).toEqual({
      tag: options.tag,
      release_run_id: '777',
      release_run_attempt: '2',
      candidate_sha: options.candidateSha
    })
  })

  it('refuses to dispatch a build with bundle evidence from a different cut', async () => {
    const remote = api()
    await expect(run(remote, { javascriptSourceSha: 'b'.repeat(40) })).rejects.toThrow(
      'The release JavaScript source does not match the candidate SHA.'
    )
    expect(remote.fetch).not.toHaveBeenCalled()
  })

  it.each([null, {}, { workflow_run_id: 0 }, { workflow_run_id: -1 }, { workflow_run_id: 1.5 }])(
    'fails closed when the dispatch cannot identify its exact child: %j',
    async (response) => {
      const remote = api(noEarlierRuns, [response == null ? 204 : 200, response])
      await expect(run(remote)).rejects.toThrow(/refusing ambiguous discovery/)
      expect(requestsAt(remote)).toEqual([
        `GET ${workflowPath}/runs`,
        `POST ${workflowPath}/dispatches`
      ])
    }
  )

  it.each(['failure', 'cancelled', 'timed_out', 'action_required', null])(
    'fails the parent job for the terminal conclusion %s',
    async (conclusion) => {
      const remote = api(noEarlierRuns, directDispatch, [200, { ...child, conclusion }])
      await expect(run(remote)).rejects.toThrow(/concluded/)
      expect(requestsAt(remote).slice(2)).toEqual([`GET ${childPath}`])
    }
  )

  it.each([
    ['id', 124],
    ['head_sha', 'b'.repeat(40)],
    ['head_branch', 'other'],
    ['run_attempt', 2],
    ['event', 'pull_request'],
    ['path', '.github/workflows/other.yml'],
    ['display_title', 'Mac release build v2026.1216.1 (777)'],
    ['actor', { login: 'operator' }],
    ['triggering_actor', { login: 'operator' }]
  ])('rejects a changed %s even if the observed conclusion is success', async (field, value) => {
    const remote = api(
      noEarlierRuns,
      directDispatch,
      [200, activeChild],
      [200, { ...child, [field]: value }],
      [202, {}]
    )
    await expect(run(remote)).rejects.toThrow(/does not match the dispatched workflow/)
    expect(requestsAt(remote).at(-1)).toBe(`POST ${childPath}/cancel`)
  })

  it('never accepts a child already rerun before metadata settles', async () => {
    const remote = api(
      noEarlierRuns,
      directDispatch,
      ...Array(7).fill([200, { ...child, run_attempt: 2 }]),
      [409, { message: 'Already completed' }]
    )
    await expect(run(remote)).rejects.toThrow(/does not match the dispatched workflow/)
    expect(
      requestsAt(remote).filter((request) => request === `POST ${workflowPath}/dispatches`)
    ).toHaveLength(1)
  })

  it('rejects a success beyond the original deadline', async () => {
    const remote = api(noEarlierRuns, directDispatch, [200, child])
    await expect(run(remote, { timeoutMinutes: 150 })).rejects.toThrow(
      /exceeded its original deadline/
    )
  })

  it('cancels an unfinished child when the wait budget expires', async () => {
    let now = start
    const remote = api(
      noEarlierRuns,
      directDispatch,
      [200, activeChild],
      [200, activeChild],
      [202, {}]
    )
    await expect(
      run(
        remote,
        { timeoutMinutes: 1, pollSeconds: 75 },
        {
          now: () => now,
          pause: async (ms) => {
            now += ms
          }
        }
      )
    ).rejects.toThrow(/Timed out after 1m/)
    expect(now).toBe(start + 60_000)
    expect(requestsAt(remote).at(-1)).toBe(`POST ${childPath}/cancel`)
  })

  it('sends child cancellation even after the parent runner has aborted its own requests', async () => {
    const controller = new AbortController()
    const remote = api(noEarlierRuns, directDispatch, [200, activeChild], [202, {}])
    await expect(
      run(
        remote,
        {},
        {
          signal: controller.signal,
          pause: async () => {
            controller.abort(new Error('Parent cancelled'))
          }
        }
      )
    ).rejects.toThrow('Parent cancelled')
    expect(requestsAt(remote).slice(2)).toEqual([`GET ${childPath}`, `POST ${childPath}/cancel`])
    expect(remote.requests.at(-1).signal.aborted).toBe(false)
  })
})

describe('macOS draft upload authorization', () => {
  const parent = {
    id: 777,
    run_attempt: 2,
    status: 'in_progress',
    conclusion: null,
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_repository: { full_name: 'zpyoung/quirky' },
    path: '.github/workflows/release-cut.yml'
  }
  function authorize(remote, runAttempt = '2') {
    return assertReleaseCutParentActive({
      ...options,
      runId: '777',
      runAttempt,
      fetchImpl: remote.fetch
    })
  }

  it('checks the live parent run before upload, including older requests that omitted the attempt', async () => {
    const remote = api([200, parent], [200, parent])
    await authorize(remote)
    await authorize(remote, '')
    expect(requestsAt(remote)).toEqual(Array(2).fill(`GET ${apiRoot}/runs/777`))
  })

  it.each([
    { status: 'completed', conclusion: 'cancelled' },
    { status: 'completed', conclusion: 'failure' },
    { status: 'completed', conclusion: 'timed_out' },
    { status: 'completed', conclusion: 'success' },
    { status: 'queued' },
    { run_attempt: 3 },
    { id: 778 },
    { head_branch: 'not-main' },
    { head_repository: { full_name: 'someone/quirky' } },
    { event: 'pull_request' },
    { path: '.github/workflows/a-different-workflow.yml' }
  ])('refuses upload if the release parent is no longer authorized: %j', async (changed) => {
    await expect(authorize(api([200, { ...parent, ...changed }]))).rejects.toThrow(
      /refusing to upload release artifacts/
    )
  })
})

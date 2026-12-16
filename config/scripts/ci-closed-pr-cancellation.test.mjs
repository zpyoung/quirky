import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { parse } from 'yaml'

const workflow = parse(readFileSync('.github/workflows/ci-closed-pr-caches.yml', 'utf8'))
const script = workflow.jobs.clean.steps[0].with.script
const repo = { owner: 'owner', repo: 'repo' }
const baseRepo = { id: 1, full_name: 'owner/repo' }
const fork = { id: 2, owner: { login: 'contributor' } }
const group = 'pr-checks-123'
const ref = 'refs/pull/123/merge'
const now = Date.parse('2026-12-11T00:30:00Z')
const open = {
  number: 123,
  state: 'open',
  created_at: '2026-12-10T23:00:00Z',
  updated_at: '2026-12-11T00:20:00Z',
  base: { repo: baseRepo },
  head: { sha: 'a'.repeat(40), ref: 'topic', repo: fork }
}
const closed = { ...open, state: 'closed', merged_at: null, closed_at: '2026-12-11T00:25:00Z' }
const run = {
  id: 42,
  repository: baseRepo,
  head_repository: fork,
  head_branch: 'topic',
  pull_requests: [{ number: 123, base: { repo: baseRepo } }],
  event: 'pull_request',
  path: '.github/workflows/pr.yml',
  status: 'in_progress',
  head_sha: 'b'.repeat(40),
  created_at: '2026-12-11T00:00:00Z'
}

function execute(options = {}) {
  const request = vi.fn(async (_route, args) => ({
    data: {
      group_name: options.returnedGroup ?? args.concurrency_group_name,
      group_members: options.members ?? [{ run_id: 42 }]
    }
  }))
  const listGroups = vi.fn(async (_route, args) => {
    const names = args.after ? options.nextGroups : (options.groups ?? [group])
    return {
      data: { concurrency_groups: names.map((group_name) => ({ group_name })) },
      ...(!args.after && options.nextGroups
        ? {
            headers: { link: '<https://api.github.com/repository?after=next%2Bcursor>; rel="next"' }
          }
        : {})
    }
  })
  const getPR = vi.fn(async () => ({ data: options.nextCurrent ?? options.current ?? open }))
  if (options.nextCurrent) {
    getPR.mockResolvedValueOnce({ data: options.current ?? open })
  }
  const listPRs = vi.fn(async ({ head }) => ({
    data: head ? (options.sourcePRs ?? [open]) : (options.closedPRs ?? [])
  }))
  const getRun = vi.fn(async ({ run_id }) => ({ data: { ...run, id: run_id, ...options.run } }))
  const cancel = vi.fn(async () => {
    if (options.cancelError) {
      throw options.cancelError
    }
  })
  const listCaches = vi.fn(async () => ({ data: { actions_caches: options.caches ?? [] } }))
  const deleteCache = vi.fn(async () => {
    if (options.deleteCacheError) {
      throw options.deleteCacheError
    }
  })
  const warning = vi.fn()
  const result = runInNewContext(`(async () => { ${script} })()`, {
    context: {
      eventName: options.eventName ?? 'schedule',
      payload: options.payload ?? { action: 'closed', number: closed.number, pull_request: closed },
      repo
    },
    github: {
      request: (route, args) => {
        if (options.requestError) {
          throw options.requestError
        }
        return args.concurrency_group_name ? request(route, args) : listGroups(route, args)
      },
      rest: {
        pulls: { get: getPR, list: listPRs },
        actions: {
          getWorkflowRun: getRun,
          cancelWorkflowRun: cancel,
          getActionsCacheList: listCaches,
          deleteActionsCacheById: deleteCache
        }
      }
    },
    core: { info: vi.fn(), warning },
    Date: class extends Date {
      static now() {
        return options.now ?? now
      }
    }
  })
  return {
    result,
    request,
    listGroups,
    getPR,
    listPRs,
    getRun,
    cancel,
    listCaches,
    deleteCache,
    warning
  }
}

it('runs metadata-only cleanup on same-repository closes and the backstop schedule', () => {
  expect(workflow.on).toEqual({
    pull_request: { types: ['closed'] },
    schedule: [expect.objectContaining({ cron: expect.any(String) })]
  })
  const admitted = (source, actor = 'author') =>
    runInNewContext(workflow.jobs.clean.if, {
      github: {
        actor,
        repository: baseRepo.full_name,
        event_name: source ? 'pull_request' : 'schedule',
        event: source ? { pull_request: { head: { repo: source } } } : {}
      }
    })
  expect(admitted(baseRepo)).toBe(true)
  expect(admitted(fork)).toBe(false)
  expect(admitted(baseRepo, 'dependabot[bot]')).toBe(false)
  expect(admitted()).toBe(true)
  expect(workflow.permissions).toEqual({ actions: 'write', 'pull-requests': 'read' })
  expect(workflow.jobs.clean.steps.map((step) => step.uses)).toEqual(['actions/github-script@v8'])
})

it.each([false, true])(
  'cleans only the closing PR (merged %s) without waiting for a sweep',
  async (merged) => {
    const { result, request, cancel, listGroups, listPRs, listCaches, deleteCache } = execute({
      eventName: 'pull_request',
      current: { ...closed, merged_at: merged ? closed.closed_at : null },
      groups: [group, 'pr-checks-124'],
      caches: [{ id: 7, ref }]
    })
    await result
    expect(listPRs).not.toHaveBeenCalled()
    if (merged) {
      expect(listGroups).not.toHaveBeenCalled()
      expect(cancel).not.toHaveBeenCalled()
    } else {
      expect(request.mock.calls.map(([, args]) => args.concurrency_group_name)).toEqual([group])
      expect(cancel).toHaveBeenCalledExactlyOnceWith({ ...repo, run_id: 42 })
    }
    expect(listCaches).toHaveBeenCalledExactlyOnceWith({ ...repo, per_page: 100, ref })
    expect(deleteCache).toHaveBeenCalledExactlyOnceWith({ ...repo, cache_id: 7 })
  }
)

it.each(['123', -1, Number.MAX_SAFE_INTEGER + 1])(
  'rejects unsafe close event IDs before any mutation or lookup: %s',
  async (number) => {
    const { result, getPR, listGroups, listCaches } = execute({
      eventName: 'pull_request',
      payload: { action: 'closed', number, pull_request: closed }
    })
    await result
    expect(getPR).not.toHaveBeenCalled()
    expect(listGroups).not.toHaveBeenCalled()
    expect(listCaches).not.toHaveBeenCalled()
  }
)

it.each([open, { ...closed, closed_at: '2026-12-11T00:26:00Z' }])(
  'ignores a close event that no longer matches the current closure: %j',
  async (current) => {
    const { result, listGroups, listCaches } = execute({
      eventName: 'pull_request',
      current
    })
    await result
    expect(listGroups).not.toHaveBeenCalled()
    expect(listCaches).not.toHaveBeenCalled()
  }
)

it('revalidates the close event before cancelling or deleting after a reopen', async () => {
  const { result, cancel, deleteCache } = execute({
    eventName: 'pull_request',
    current: closed,
    nextCurrent: open,
    caches: [{ id: 7, ref }]
  })
  await result
  expect(cancel).not.toHaveBeenCalled()
  expect(deleteCache).not.toHaveBeenCalled()
})

it('uses the PR concurrency-group API and cancels the matched run', async () => {
  const { result, request, cancel } = execute()
  await result
  expect(
    request.mock.calls.every(
      ([route, args]) =>
        route === 'GET /repos/{owner}/{repo}/actions/concurrency_groups/{concurrency_group_name}' &&
        args.headers['X-GitHub-Api-Version'] === '2026-03-10'
    )
  ).toBe(true)
  expect(cancel.mock.calls).toEqual([[{ owner: 'owner', repo: 'repo', run_id: 42 }]])
  expect(request).toHaveBeenCalledExactlyOnceWith(
    'GET /repos/{owner}/{repo}/actions/concurrency_groups/{concurrency_group_name}',
    { ...repo, headers: { 'X-GitHub-Api-Version': '2026-03-10' }, concurrency_group_name: group }
  )
})

it('ignores unrelated groups and resumes the server cursor without following its URL', async () => {
  const { result, listGroups, getPR, cancel } = execute({
    groups: ['pr-checks-123-extra', 'release-123', 'pr-checks-9007199254740992'],
    nextGroups: [group]
  })
  await result
  expect(listGroups.mock.calls[1][1].after).toBe('next+cursor')
  expect(getPR.mock.calls.map(([args]) => args.pull_number)).toEqual([123, 123])
  expect(cancel).toHaveBeenCalledOnce()
})

it('lets a later group go first on the next scheduled pass', async () => {
  const groups = [group, 'node-server-123']
  const first = execute({ groups })
  await first.result
  const next = execute({ groups, now: now + 60 * 60 * 1000 })
  await next.result
  expect(first.request.mock.calls[0][1].concurrency_group_name).not.toBe(
    next.request.mock.calls[0][1].concurrency_group_name
  )
  expect(first.cancel).toHaveBeenCalledOnce()
  expect(next.cancel).toHaveBeenCalledOnce()
})

it.each([
  { id: 41 },
  { event: 'push' },
  { event: 'workflow_dispatch' },
  { path: '.github/workflows/release-cut.yml' },
  { status: 'completed' },
  { head_sha: open.head.sha },
  { head_sha: 'invalid' },
  { created_at: 'invalid' },
  { created_at: '2026-12-11T00:21:00Z' },
  { pull_requests: [{ number: 124, base: { repo: baseRepo } }] },
  { pull_requests: [{ number: 123, base: { repo: { id: 987 } } }] },
  { repository: { id: 987 } }
])('preserves unrelated, current, or unverifiable runs: %j', async (candidate) => {
  const { result, cancel } = execute({ run: candidate })
  await result
  expect(cancel).not.toHaveBeenCalled()
})

it('accepts a fork run without PR associations only for its unique exact source', async () => {
  const { result, listPRs, cancel } = execute({ run: { pull_requests: [] } })
  await result
  expect(listPRs).toHaveBeenCalledWith({
    ...repo,
    state: 'all',
    head: 'contributor:topic',
    per_page: 2
  })
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ ...repo, run_id: 42 })
})

it.each([[[]], [[open, { ...open, number: 124 }]]])(
  'preserves an unassociated run without a unique source PR: %j',
  async (sourcePRs) => {
    const { result, cancel } = execute({ run: { pull_requests: [] }, sourcePRs })
    await result
    expect(cancel).not.toHaveBeenCalled()
  }
)

it('preserves work when head identity changes during lookup', async () => {
  const { result, cancel } = execute({
    nextCurrent: { ...open, head: { ...open.head, sha: run.head_sha } }
  })
  await result
  expect(cancel).not.toHaveBeenCalled()
})

it('cancels old unmerged work but preserves post-close and merged work', async () => {
  const obsolete = execute({ current: closed })
  await obsolete.result
  expect(obsolete.cancel).toHaveBeenCalledOnce()

  for (const candidate of [
    { current: closed, run: { created_at: '2026-12-11T00:26:00Z' } },
    { current: { ...closed, merged_at: closed.closed_at } },
    { current: closed, nextCurrent: open },
    { current: closed, nextCurrent: { ...closed, closed_at: '2026-12-11T00:26:00Z' } }
  ]) {
    const { result, cancel } = execute(candidate)
    await result
    expect(cancel).not.toHaveBeenCalled()
  }
})

it('does not cancel jobs or run identities absent from the active group', async () => {
  const { result, getRun, cancel } = execute({
    members: [{ run_id: 42, job_id: 10 }, { run_id: '42' }]
  })
  await result
  expect(getRun).not.toHaveBeenCalled()
  expect(cancel).not.toHaveBeenCalled()
})

it('surfaces inconsistent group metadata and permission failures', async () => {
  await expect(execute({ returnedGroup: 'pr-checks-124' }).result).rejects.toThrow(
    'Unexpected concurrency group response'
  )
  await expect(execute({ requestError: { status: 403 } }).result).rejects.toEqual({ status: 403 })
  await expect(execute({ cancelError: { status: 403 } }).result).rejects.toEqual({ status: 403 })
  await expect(execute({ cancelError: { status: 409 } }).result).resolves.toBeUndefined()
})

it('removes only the merge-ref caches of a recently closed PR, including merged PRs', async () => {
  const merged = { ...closed, merged_at: closed.closed_at }
  const { result, listCaches, deleteCache } = execute({
    groups: [],
    closedPRs: [merged, { ...closed, number: 124, closed_at: '2026-12-09T00:00:00Z' }],
    current: merged,
    caches: [{ id: 7, ref }]
  })
  await result
  expect(listCaches).toHaveBeenCalledExactlyOnceWith({ ...repo, per_page: 100, ref })
  expect(deleteCache).toHaveBeenCalledExactlyOnceWith({ ...repo, cache_id: 7 })
})

it('refuses a mismatched cache ref and stops deleting immediately after a reopen', async () => {
  const mismatched = execute({
    groups: [],
    closedPRs: [closed],
    current: closed,
    caches: [{ id: 7, ref: 'refs/heads/main' }]
  })
  await expect(mismatched.result).rejects.toThrow('Unexpected PR cache response')
  expect(mismatched.deleteCache).not.toHaveBeenCalled()

  const reopened = execute({
    groups: [],
    closedPRs: [closed],
    current: closed,
    nextCurrent: open,
    caches: [
      { id: 7, ref },
      { id: 8, ref }
    ]
  })
  await reopened.result
  expect(reopened.deleteCache).toHaveBeenCalledExactlyOnceWith({ ...repo, cache_id: 7 })
})

it('tolerates an eviction race without swallowing cache permission failures', async () => {
  const options = { groups: [], closedPRs: [closed], current: closed, caches: [{ id: 7, ref }] }
  await expect(execute({ ...options, deleteCacheError: { status: 404 } }).result).resolves.toBe(
    undefined
  )
  await expect(execute({ ...options, deleteCacheError: { status: 403 } }).result).rejects.toEqual({
    status: 403
  })
})

it.each(['schedule', 'pull_request'])('keeps separate API budgets on %s', async (eventName) => {
  const { result, cancel, listCaches, deleteCache, warning } = execute({
    eventName,
    members: Array.from({ length: 100 }, (_, index) => ({ run_id: 42 + index })),
    closedPRs: [closed],
    current: closed,
    caches: [{ id: 7, ref }]
  })
  await result
  expect(cancel.mock.calls.length).toBeLessThan(20)
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('active-run API budget'))
  expect(listCaches).toHaveBeenCalledOnce()
  expect(deleteCache).toHaveBeenCalledOnce()
})

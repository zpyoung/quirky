import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GithubEnterpriseRepositoryModule from './github-enterprise-repository'

const { ghExecFileAsyncMock, getOwnerRepoMock, rateLimitGuardMock } = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn(),
  getOwnerRepoMock: vi.fn(),
  rateLimitGuardMock: vi.fn(() => ({ blocked: false }))
}))

vi.mock('./gh-utils', () => ({
  execFileAsync: vi.fn(),
  ghExecFileAsync: ghExecFileAsyncMock,
  githubRepoContext: (repoPath: string, connectionId?: string | null) => ({
    repoPath,
    connectionId: connectionId ?? null
  }),
  ghRepoExecOptions: (context: { repoPath: string }) => ({ cwd: context.repoPath }),
  getOwnerRepo: getOwnerRepoMock,
  getIssueOwnerRepo: vi.fn(),
  // Why: origin repository resolution calls getOwnerRepoForRemote, not getOwnerRepo.
  getOwnerRepoForRemote: (
    repoPath: string,
    remoteName: string,
    connectionId?: string | null,
    localGitOptions?: unknown
  ) =>
    remoteName === 'origin'
      ? getOwnerRepoMock(repoPath, connectionId, localGitOptions)
      : Promise.resolve(null),
  extractExecError: vi.fn((err: unknown) => ({ stderr: String(err), stdout: '' })),
  acquire: vi.fn(),
  release: vi.fn(),
  _resetOwnerRepoCache: vi.fn()
}))

vi.mock('../git/runner', () => ({
  gitExecFileAsync: vi.fn()
}))

vi.mock('./github-enterprise-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof GithubEnterpriseRepositoryModule>()),
  isGitHubHostAuthenticated: vi.fn().mockResolvedValue(true)
}))

vi.mock('./rate-limit', () => ({
  rateLimitGuard: rateLimitGuardMock,
  noteRateLimitSpend: vi.fn(),
  repositoryRateLimitGuard: vi.fn(() => ({ blocked: false })),
  noteRepositoryRateLimitSpend: vi.fn(),
  spendsSharedGitHubComQuota: vi.fn(() => true)
}))

import { getPRCheckDetails } from './client/check/get-pr-check-details'
import { _resetOwnerRepoCache } from './gh-utils'

const reply = (body: unknown) => ({ stdout: JSON.stringify(body) })
const WIDGETS = { owner: 'acme', repo: 'widgets' }
const ACTION_URL = 'https://github.com/acme/widgets/actions/runs/77/job/88'
const TIMES = { started_at: '2026-05-18T19:00:00Z', completed_at: '2026-05-18T19:02:00Z' }
const checkRun = (name: string, conclusion: string, extra: Record<string, unknown> = {}) =>
  reply({
    name,
    status: 'completed',
    conclusion,
    html_url: ACTION_URL,
    details_url: ACTION_URL,
    check_suite: { workflow_run: { id: 77 } },
    ...extra
  })
const workflowJob = (
  id: number,
  name: string,
  conclusion: string,
  step: string,
  extra: Record<string, unknown> = {}
) => ({
  id,
  name,
  status: 'completed',
  conclusion,
  completed_at: TIMES.completed_at,
  html_url: ACTION_URL,
  steps: [{ name: step, status: 'completed', conclusion }],
  ...extra
})

function expectGhRead(call: number, args: string[]): void {
  expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
    call,
    args,
    expect.objectContaining({
      cwd: '/repo-root',
      host: 'github.com',
      signal: expect.any(AbortSignal)
    }),
    expect.objectContaining({ onTerminationPending: expect.any(Function) })
  )
}

/** The request must fail on the host deadline once its 25 seconds elapse. */
async function expectDeadline(): Promise<void> {
  const request = getPRCheckDetails('/repo-root', { checkRunId: 88 })
  const rejection = expect(request).rejects.toThrow('Timed out loading check details.')
  await vi.advanceTimersByTimeAsync(25_000)
  await rejection
}

describe('getPRCheckDetails', () => {
  beforeEach(() => {
    ghExecFileAsyncMock.mockReset()
    getOwnerRepoMock.mockReset()
    rateLimitGuardMock.mockReset()
    rateLimitGuardMock.mockReturnValue({ blocked: false })
    _resetOwnerRepoCache()
  })
  afterEach(() => vi.useRealTimers())

  it('fetches check-run output, annotations, and workflow jobs for inline details', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(WIDGETS)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        checkRun('track-community-pr', 'success', {
          ...TIMES,
          output: { title: 'Successful', summary: 'Tracked community PR', text: 'No issues found.' }
        })
      )
      .mockResolvedValueOnce(
        reply([
          {
            path: '.github/workflows/community.yml',
            start_line: 12,
            end_line: 12,
            annotation_level: 'notice',
            title: 'Tracked',
            message: 'Community PR tracked.',
            raw_details: 'details'
          }
        ])
      )
      .mockResolvedValueOnce(
        reply({
          jobs: [workflowJob(8801, 'track-community-pr', 'success', 'Run tracker', TIMES)]
        })
      )

    const details = await getPRCheckDetails('/repo-root', {
      checkRunId: 88,
      checkName: 'track-community-pr'
    })

    expect(details).toMatchObject({
      name: 'track-community-pr',
      status: 'completed',
      conclusion: 'success',
      title: 'Successful',
      summary: 'Tracked community PR',
      text: 'No issues found.',
      annotations: [
        {
          path: '.github/workflows/community.yml',
          startLine: 12,
          endLine: 12,
          annotationLevel: 'notice',
          title: 'Tracked',
          message: 'Community PR tracked.',
          rawDetails: 'details'
        }
      ],
      jobs: [
        {
          id: 8801,
          name: 'track-community-pr',
          conclusion: 'success',
          logTail: null,
          steps: [{ name: 'Run tracker', status: 'completed', conclusion: 'success' }]
        }
      ]
    })
    expectGhRead(1, ['api', 'repos/acme/widgets/check-runs/88'])
    expectGhRead(2, ['api', 'repos/acme/widgets/check-runs/88/annotations?per_page=20'])
    expectGhRead(3, ['api', 'repos/acme/widgets/actions/runs/77/jobs?per_page=100'])
  })

  it.each([
    { status: 'completed', count: 0, calls: 1 },
    { status: 'in_progress', count: 0, calls: 2 },
    { status: 'completed', count: 1, calls: 2 },
    { status: 'completed', count: undefined, calls: 2 }
  ])(
    'only skips authoritative empty annotations for a completed check: %j',
    async ({ status, count, calls }) => {
      getOwnerRepoMock.mockResolvedValueOnce(WIDGETS)
      ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
        if (args[1] === 'repos/acme/widgets/check-runs/88') {
          return reply({
            name: 'verify',
            status,
            conclusion: status === 'completed' ? 'failure' : null,
            output: { title: 'Output retained', summary: 'Details', annotations_count: count }
          })
        }
        if (args[1] === 'repos/acme/widgets/check-runs/88/annotations?per_page=20') {
          const annotation = {
            path: 'src/index.ts',
            start_line: 1,
            end_line: 1,
            annotation_level: 'failure',
            message: 'Retained'
          }
          return reply(count === 1 ? [annotation] : [])
        }
        throw new Error(`Unexpected request: ${args.join(' ')}`)
      })
      const details = await getPRCheckDetails('/repo-root', { checkRunId: 88 })
      expect(details).toMatchObject({ title: 'Output retained', summary: 'Details', status })
      expect(details?.annotations).toHaveLength(count === 1 ? 1 : 0)
      expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(calls)
    }
  )

  it('rejects provider failures so callers can distinguish them from unavailable details', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(WIDGETS)
    ghExecFileAsyncMock.mockRejectedValueOnce(new Error('authentication failed'))

    await expect(getPRCheckDetails('/repo-root', { checkRunId: 88 })).rejects.toThrow(
      'Could not load check details.'
    )
  })

  it('aborts host work at the cumulative check-details deadline', async () => {
    vi.useFakeTimers()
    getOwnerRepoMock.mockResolvedValueOnce(WIDGETS)
    ghExecFileAsyncMock.mockImplementation(
      (_args: string[], options: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
            { once: true }
          )
        })
    )
    await expectDeadline()
  })

  it('stops waiting for shared repository resolution at the host deadline', async () => {
    vi.useFakeTimers()
    getOwnerRepoMock.mockImplementationOnce(() => new Promise(() => {}))
    await expectDeadline()
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('fetches sliced log tails for failed workflow jobs only', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(WIDGETS)
    const logLines = Array.from({ length: 210 }, (_, index) => `line ${index} ${'x'.repeat(120)}`)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(checkRun('verify', 'failure'))
      .mockResolvedValueOnce(reply([]))
      .mockResolvedValueOnce(
        reply({
          jobs: [
            workflowJob(8801, 'verify', 'startup_failure', 'Run tests'),
            workflowJob(8802, 'lint', 'success', 'Run lint')
          ]
        })
      )
      .mockResolvedValueOnce({ stdout: logLines.join('\n') })

    const details = await getPRCheckDetails('/repo-root', { checkRunId: 88 })

    expect(details?.jobs[0]).toMatchObject({
      id: 8801,
      name: 'verify',
      conclusion: 'startup_failure'
    })
    expect(details?.jobs[0].logTail).toContain('line 209')
    expect(details?.jobs[0].logTail).not.toContain('line 0')
    expect(Buffer.from(details?.jobs[0].logTail ?? '', 'utf8').byteLength).toBeLessThanOrEqual(
      16 * 1024
    )
    expect(details?.jobs[1]).toMatchObject({
      id: 8802,
      name: 'lint',
      conclusion: 'success',
      logTail: null
    })
    expectGhRead(4, [
      'api',
      'repos/acme/widgets/actions/jobs/8801/logs',
      '--allow-escape-sequences'
    ])
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(4)
  })

  it('isolates failed-job log tails for the same job ID on different GitHub hosts', async () => {
    ghExecFileAsyncMock.mockImplementation(async (args: string[], options?: { host?: string }) => {
      const endpoint = args.find((arg) => arg.startsWith('repos/')) ?? ''
      const enterprise = options?.host === 'github.acme-corp.com'
      if (endpoint.endsWith('/check-runs/99')) {
        return checkRun('verify', 'failure')
      }
      if (endpoint.endsWith('/check-runs/99/annotations?per_page=20')) {
        return reply([])
      }
      if (endpoint.endsWith('/actions/runs/77/jobs?per_page=100')) {
        return reply({
          jobs: [
            { id: 9901, name: 'verify', status: 'completed', conclusion: 'failure', steps: [] }
          ]
        })
      }
      if (endpoint.endsWith('/actions/jobs/9901/logs')) {
        return { stdout: enterprise ? 'enterprise log' : 'github.com log' }
      }
      throw new Error(`unexpected gh call: ${args.join(' ')}`)
    })

    const githubDotCom = await getPRCheckDetails('/repo-root', {
      checkRunId: 99,
      prRepo: { ...WIDGETS, host: 'github.com' }
    })
    const enterprise = await getPRCheckDetails('/repo-root', {
      checkRunId: 99,
      prRepo: { ...WIDGETS, host: 'github.acme-corp.com' }
    })

    expect(githubDotCom?.jobs[0]?.logTail).toBe('github.com log')
    expect(enterprise?.jobs[0]?.logTail).toBe('enterprise log')
    const logCalls = ghExecFileAsyncMock.mock.calls.filter(([args]) =>
      args.some((arg) => arg.endsWith('/actions/jobs/9901/logs'))
    )
    expect(logCalls).toHaveLength(2)
    expect(logCalls[1]?.[1]).toEqual(expect.objectContaining({ host: 'github.acme-corp.com' }))
  })

  it('reads a fine-grained token check from its Actions job when the check run is refused', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(WIDGETS)
    const job = {
      id: 71,
      run_id: 7,
      name: 'pytest',
      status: 'completed',
      conclusion: 'success',
      html_url: 'https://github.com/acme/widgets/actions/runs/7/job/71',
      started_at: '2026-11-10T10:00:00Z',
      completed_at: '2026-11-10T10:05:00Z',
      steps: []
    }
    ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      const path = args.at(-1) ?? ''
      if (path.includes('/check-runs/71')) {
        throw Object.assign(new Error(`Command failed: gh api ${path}`), {
          stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n',
          stdout: ''
        })
      }
      if (path.endsWith('/actions/jobs/71')) {
        return reply(job)
      }
      if (path.includes('/actions/runs/7/jobs')) {
        return reply({ jobs: [job] })
      }
      throw new Error(`unexpected ${path}`)
    })

    const details = await getPRCheckDetails('/repo-root', {
      checkRunId: 71,
      workflowRunId: 7,
      checkName: 'pytest'
    })

    expect(details).toMatchObject({
      name: 'pytest',
      status: 'completed',
      conclusion: 'success',
      url: 'https://github.com/acme/widgets/actions/runs/7/job/71',
      startedAt: '2026-11-10T10:00:00Z',
      completedAt: '2026-11-10T10:05:00Z',
      jobs: [{ id: 71, name: 'pytest', status: 'completed', conclusion: 'success' }]
    })
  })
})

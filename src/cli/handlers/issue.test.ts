import { beforeEach, describe, expect, it, vi } from 'vitest'

const callMock = vi.fn()

vi.mock('../runtime-client', () => {
  class RuntimeClient {
    readonly isRemote = false
    call = callMock
    getCliStatus = vi.fn()
    openQuirky = vi.fn()
  }

  class RuntimeClientError extends Error {
    readonly code: string
    readonly data?: unknown

    constructor(code: string, message: string, data?: unknown) {
      super(message)
      this.code = code
      this.data = data
    }
  }

  class RuntimeRpcFailureError extends RuntimeClientError {
    readonly response: unknown

    constructor(response: unknown) {
      super('runtime_error', 'runtime_error')
      this.response = response
    }
  }

  return { RuntimeClient, RuntimeClientError, RuntimeRpcFailureError }
})

import { main } from '../index'
import { buildWorktree, okFixture, queueFixtures, worktreeListFixture } from '../test-fixtures'
import type { IssueRecord } from '../../shared/issues/issue-types'

function existingIssue(): IssueRecord {
  return {
    uid: 'uid-12',
    id: 'QRK-12',
    projectKey: 'project:p-quirky',
    number: 12,
    kind: 'bug',
    title: 'Remote install lock flakes',
    description: '',
    status: 'todo',
    cancelReason: null,
    priority: 'high',
    labels: [],
    location: null,
    relations: [],
    linkedWork: [],
    filedBy: { kind: 'human' },
    workedBy: null,
    aliases: [],
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    lastTouchedAt: 1
  }
}

const CREATE_ARGS = ['issue', 'create', '--kind', 'bug', '--title', 'Remote install lock flake']

describe('quirky issue create', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    callMock.mockReset()
    process.exitCode = undefined
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('prints the matches with next steps and exits 5 when similar issues stop the filing', async () => {
    queueFixtures(
      callMock,
      worktreeListFixture([buildWorktree('/tmp/repo', 'feature')]),
      okFixture('status', { capabilities: ['issues.v1'] }),
      okFixture('create', {
        kind: 'duplicates',
        matches: [{ issue: existingIssue(), possibleRegression: false }]
      })
    )

    await main(CREATE_ARGS, '/tmp/repo')

    expect(callMock).toHaveBeenNthCalledWith(
      3,
      'issues.create',
      expect.objectContaining({
        kind: 'bug',
        title: 'Remote install lock flake',
        target: { workspace: 'repo::/tmp/repo' }
      }),
      expect.objectContaining({ orchestrationCompatibilityEvidence: expect.anything() })
    )
    const output = String(vi.mocked(console.log).mock.calls[0][0])
    expect(output).toContain('QRK-12')
    expect(output).toContain('quirky issue comment QRK-12')
    expect(output).toContain('--not-duplicate')
    expect(process.exitCode).toBe(5)
  })

  it('sends notDuplicate through and prints the hint on stderr when the bug is filed', async () => {
    queueFixtures(
      callMock,
      okFixture('status', { capabilities: ['issues.v1'] }),
      okFixture('create', {
        kind: 'created',
        issue: existingIssue(),
        similar: [],
        hint: 'Bugs with a location and description are easier to act on.'
      })
    )

    await main([...CREATE_ARGS, '--workspace', 'repo::/tmp/repo', '--not-duplicate'], '/tmp/repo')

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'issues.create',
      expect.objectContaining({ notDuplicate: true }),
      expect.anything()
    )
    expect(vi.mocked(console.error).mock.calls[0][0]).toBe(
      'Bugs with a location and description are easier to act on.'
    )
    expect(process.exitCode).toBeUndefined()
  })

  it('refuses a host without issues.v1 and points at quirky ledger', async () => {
    queueFixtures(callMock, okFixture('status', { capabilities: ['ledger.v1'] }))

    await main([...CREATE_ARGS, '--workspace', 'repo::/tmp/repo'], '/tmp/repo')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(console.error).mock.calls[0][0])).toContain(
      'This host runs an older Quirky without Issues; update it, or use `quirky ledger`.'
    )
    expect(process.exitCode).toBe(6)
  })
})

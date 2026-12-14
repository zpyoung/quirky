import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IssueRecord } from '../../../shared/issues/issue-types'
import {
  isIssuesReadOnlyHostError,
  issuesComment,
  issuesConflictCurrent,
  issuesCreate,
  issuesList,
  issuesSummary,
  issuesUpdate
} from './runtime-issues-client'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import { requestLedger } from './runtime-ledger-client'

vi.mock('./runtime-rpc-client', () => ({
  callRuntimeRpc: vi.fn(),
  runtimeEnvironmentSupportsCapability: vi.fn()
}))
vi.mock('./runtime-ledger-client', () => ({ requestLedger: vi.fn() }))

const REMOTE = { kind: 'environment', environmentId: 'env-1' } as const

function issueRecord(overrides: Partial<IssueRecord>): IssueRecord {
  return {
    uid: 'u1',
    id: 'QRK-41',
    projectKey: 'project:p1',
    number: 41,
    kind: 'bug',
    title: 'Reattach quarantine',
    description: '',
    status: 'todo',
    cancelReason: null,
    priority: 'none',
    labels: [],
    location: null,
    relations: [],
    linkedWork: [],
    filedBy: { kind: 'human' },
    workedBy: null,
    aliases: [],
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    lastTouchedAt: 0,
    ...overrides
  }
}

function hostSupports(capabilities: string[]): void {
  vi.mocked(runtimeEnvironmentSupportsCapability).mockImplementation(async (_env, capability) =>
    capabilities.includes(capability)
  )
}

beforeEach(() => {
  vi.mocked(callRuntimeRpc).mockReset()
  vi.mocked(requestLedger).mockReset()
  vi.mocked(runtimeEnvironmentSupportsCapability).mockReset()
})

describe('issues client against a host that only has the ledger', () => {
  beforeEach(() => hostSupports(['ledger.v1']))

  it('refuses list and summary without fetching independent ledger data', async () => {
    const target = { project: 'project:p1' }
    await expect(issuesList(REMOTE, { target })).rejects.toSatisfy(isIssuesReadOnlyHostError)
    await expect(issuesSummary(REMOTE, { target })).rejects.toSatisfy(isIssuesReadOnlyHostError)
    expect(callRuntimeRpc).not.toHaveBeenCalled()
    expect(requestLedger).not.toHaveBeenCalled()
  })

  it('throws a typed read-only error for every mutation', async () => {
    const attempts = [
      issuesUpdate(REMOTE, { id: 'bug-12', title: 'x' }),
      issuesCreate(REMOTE, { target: { project: 'project:p1' }, kind: 'bug', title: 'x' }),
      issuesComment(REMOTE, { id: 'bug-12', body: 'x' })
    ]
    for (const attempt of attempts) {
      await expect(attempt).rejects.toSatisfy(isIssuesReadOnlyHostError)
    }
    expect(callRuntimeRpc).not.toHaveBeenCalled()
    expect(requestLedger).not.toHaveBeenCalled()
  })
})

describe('issues client against a host with issues.v1', () => {
  beforeEach(() => hostSupports(['issues.v1', 'ledger.v1']))

  it('calls the issues method and exposes the current record of a conflict', async () => {
    const current = issueRecord({ revision: 7 })
    vi.mocked(callRuntimeRpc).mockRejectedValue(
      new RuntimeRpcCallError({
        id: '1',
        ok: false,
        error: { code: 'conflict', message: 'stale revision', data: { current } }
      })
    )

    const failure = await issuesUpdate(REMOTE, { id: 'QRK-41', ifRevision: 3, title: 'x' }).catch(
      (error: unknown) => error
    )

    expect(callRuntimeRpc).toHaveBeenCalledWith(REMOTE, 'issues.update', {
      id: 'QRK-41',
      ifRevision: 3,
      title: 'x'
    })
    expect(issuesConflictCurrent(failure)).toEqual(current)
    expect(requestLedger).not.toHaveBeenCalled()
  })
})

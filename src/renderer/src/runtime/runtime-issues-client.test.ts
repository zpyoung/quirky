import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LedgerEntry, LedgerResponse, LedgerSummary } from '../../../shared/ledger'
import type { IssueRecord } from '../../../shared/issues/issue-types'
import {
  clearIssuesHostModeCache,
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

function ledgerEntry(overrides: Partial<LedgerEntry>): LedgerEntry {
  return {
    id: 'bug-12',
    type: 'bug',
    sequence: 12,
    revision: 3,
    content: { title: 'Reattach quarantine', severity: 'critical', file: 'src/pty.ts:88' },
    state: 'open',
    reviewed: false,
    origin: {},
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-03T00:00:00.000Z',
    history: [],
    latestContentActor: { kind: 'agent', tool: 'claude', model: null, providerSessionId: null },
    ...overrides
  }
}

function ledgerSummary(overrides: Partial<LedgerSummary>): LedgerSummary {
  return {
    ledgerId: 'ledger-1',
    tier: 'project',
    revision: 1,
    owner: { tier: 'project', id: 'p1' },
    formerOwner: null,
    runtime: { runtimeId: 'r', profileId: 'p' },
    entryCount: 0,
    nextSequence: 1,
    staleAfterDays: 90,
    sourceEquivalences: [],
    ...overrides
  }
}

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
  clearIssuesHostModeCache()
  vi.mocked(callRuntimeRpc).mockReset()
  vi.mocked(requestLedger).mockReset()
  vi.mocked(runtimeEnvironmentSupportsCapability).mockReset()
})

describe('issues client against a host that only has the ledger', () => {
  beforeEach(() => hostSupports(['ledger.v1']))

  it('maps ledger entries into issues and never calls issues.* methods', async () => {
    const response: LedgerResponse = {
      schemaVersion: 1,
      runtime: { runtimeId: 'r', profileId: 'p' },
      ledger: ledgerSummary({ revision: 9 }),
      entries: [
        ledgerEntry({}),
        ledgerEntry({
          id: 'deferred-6',
          type: 'deferred',
          state: 'resolved',
          content: { title: 'Spike' }
        }),
        ledgerEntry({ id: 'decision-1', type: 'decision', content: { title: 'Use SQLite' } }),
        ledgerEntry({
          id: 'proposal-2',
          type: 'proposal',
          state: 'archived',
          content: { title: 'Idea' }
        })
      ]
    }
    vi.mocked(requestLedger).mockResolvedValue(response)

    const result = await issuesList(REMOTE, { target: { project: 'project:p1' } })

    expect(requestLedger).toHaveBeenCalledWith(
      { operation: 'list', target: { owner: { tier: 'project', id: 'p1' } } },
      'env-1'
    )
    expect(callRuntimeRpc).not.toHaveBeenCalled()
    expect(result.revision).toBe(9)
    expect(
      result.issues.map((issue) => [issue.id, issue.kind, issue.status, issue.priority])
    ).toEqual([
      ['bug-12', 'bug', 'backlog', 'urgent'],
      ['deferred-6', 'task', 'done', 'none'],
      ['proposal-2', 'idea', 'canceled', 'none']
    ])
    expect(result.issues[0]).toMatchObject({
      location: { path: 'src/pty.ts', line: 88 },
      filedBy: { kind: 'agent', tool: 'claude' }
    })
  })

  it('serves the summary from the ledger catalog', async () => {
    vi.mocked(requestLedger).mockResolvedValue({
      schemaVersion: 1,
      runtime: { runtimeId: 'r', profileId: 'p' },
      ledger: null,
      ledgers: [ledgerSummary({ revision: 4, entryCount: 5 })]
    })

    const summary = await issuesSummary(REMOTE, { target: { project: 'project:p1' } })

    expect(summary.perProject).toMatchObject([
      { projectKey: 'ledger-1', openCount: 5, triageCount: 0 }
    ])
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

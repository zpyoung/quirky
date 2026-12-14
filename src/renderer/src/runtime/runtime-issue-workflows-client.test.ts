import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import {
  clearIssueWorkflowsSupportCache,
  IssueWorkflowsRpcError,
  issueWorkflowsConflictReason,
  issueWorkflowsReview,
  issueWorkflowsSupported
} from './runtime-issue-workflows-client'

vi.mock('./runtime-rpc-client', () => ({
  callRuntimeRpc: vi.fn(),
  runtimeEnvironmentSupportsCapability: vi.fn()
}))

const REMOTE = { kind: 'environment', environmentId: 'env-1' } as const

beforeEach(() => {
  clearIssueWorkflowsSupportCache()
  vi.mocked(callRuntimeRpc).mockReset()
  vi.mocked(runtimeEnvironmentSupportsCapability).mockReset()
})

describe('issueWorkflowsSupported', () => {
  it('treats this build as supporting workflows without asking a host', async () => {
    await expect(issueWorkflowsSupported({ kind: 'local' })).resolves.toBe(true)
    expect(runtimeEnvironmentSupportsCapability).not.toHaveBeenCalled()
  })

  it('asks a paired host for the capability once within the cache window', async () => {
    vi.mocked(runtimeEnvironmentSupportsCapability).mockResolvedValue(false)

    await expect(issueWorkflowsSupported(REMOTE)).resolves.toBe(false)
    await expect(issueWorkflowsSupported(REMOTE)).resolves.toBe(false)

    expect(runtimeEnvironmentSupportsCapability).toHaveBeenCalledTimes(1)
    expect(runtimeEnvironmentSupportsCapability).toHaveBeenCalledWith('env-1', 'issue-workflows.v1')
  })
})

describe('issues.workflows.* errors', () => {
  it('surfaces the conflict reason a review refusal carries', async () => {
    vi.mocked(callRuntimeRpc).mockRejectedValue(
      new RuntimeRpcCallError({
        id: '1',
        ok: false,
        error: { code: 'conflict', message: 'changed', data: { reason: 'proposal_changed' } }
      })
    )

    const failure = await issueWorkflowsReview(REMOTE, {
      target: { project: 'project:p1' },
      workflow: 'hot-bugs',
      rev: 5,
      contentHash: 'abc',
      decision: 'accept'
    }).catch((error: unknown) => error)

    expect(callRuntimeRpc).toHaveBeenCalledWith(
      REMOTE,
      'issues.workflows.review',
      expect.objectContaining({ rev: 5, contentHash: 'abc', decision: 'accept' })
    )
    expect(failure).toBeInstanceOf(IssueWorkflowsRpcError)
    expect(issueWorkflowsConflictReason(failure)).toBe('proposal_changed')
  })

  it('reports no conflict reason for other failures', () => {
    expect(issueWorkflowsConflictReason(new Error('boom'))).toBeNull()
    expect(
      issueWorkflowsConflictReason(new IssueWorkflowsRpcError('invalid_argument', 'bad'))
    ).toBeNull()
  })
})

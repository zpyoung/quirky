import type { HostedReviewCreationEligibility } from '../../../src/shared/hosted-review'
import { rpcOk, type rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'

// No lookup outcome by default: an older host sends none.
export function reviewEligibility(
  overrides: Partial<HostedReviewCreationEligibility> = {}
): Omit<HostedReviewCreationEligibility, 'reviewLookupOutcome'> &
  Partial<Pick<HostedReviewCreationEligibility, 'reviewLookupOutcome'>> {
  return {
    provider: 'github',
    review: null,
    canCreate: true,
    blockedReason: null,
    nextAction: null,
    defaultBaseRef: 'main',
    title: 'feature',
    body: '',
    ...overrides
  }
}

export function gitStatusReply(
  entries: unknown[],
  upstreamStatus = { hasUpstream: true, ahead: 0, behind: 0 }
) {
  return { entries, conflictOperation: 'unknown', branch: 'feature/x', head: 'sha', upstreamStatus }
}

export function gitEntry(area: 'unstaged' | 'untracked' | 'staged') {
  return { path: 'a.ts', status: 'modified', area }
}

/** Replies to the workspace-base reads sent before each eligibility request, with no base set. */
export const noConfiguredBase = (): RpcResponse[] => [rpcOk({ worktree: {} }), rpcOk({ repos: [] })]

export const ELIGIBILITY_METHODS = [
  'worktree.show',
  'repo.list',
  'hostedReview.getCreationEligibility'
]

export function sentMethods(client: ReturnType<typeof rpcTestClient>): string[] {
  return client.sendRequest.mock.calls.map(([method]) => method)
}

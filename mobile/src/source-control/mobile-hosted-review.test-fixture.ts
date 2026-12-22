import type { HostedReviewCreationEligibility } from '../../../src/shared/hosted-review'
import type { rpcTestClient } from '../test-support/rpc-test-client'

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

export function sentMethods(client: ReturnType<typeof rpcTestClient>): string[] {
  return client.sendRequest.mock.calls.map(([method]) => method)
}

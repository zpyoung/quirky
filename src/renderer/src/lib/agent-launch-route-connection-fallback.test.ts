import { describe, expect, it } from 'vitest'
import { buildAgentLaunchRouteInput, type AgentLaunchRouteStore } from './agent-launch-route-input'
import { getConnectionIdFromState } from './connection-owner-resolution'

// Deliberately un-mocked: the defect this pins lives in the owner resolution itself, so a suite
// that stages `getConnectionIdFromState` cannot catch it. Grok is the agent the answer routes on —
// only agents whose hook discloses no transcript path read the local-readability input at all.
const WORKTREE_ID = 'repo-1::/repo/wt-1'
const WORKSPACE = { kind: 'git-worktree', worktreeId: WORKTREE_ID, repoId: 'repo-1' } as const

/** Rival repos publishing the same worktree id on different hosts: the documented case where owner
 *  resolution refuses to name a connection rather than authorize a local read of a remote path. */
function storeWithAmbiguousWorktreeRows(
  repoConnectionId: string | null
): AgentLaunchRouteStore & { repos: unknown[] } {
  return {
    repos: [{ id: 'repo-1', path: '/repo', connectionId: repoConnectionId }],
    worktreesByRepo: {
      'repo-1': [{ id: WORKTREE_ID, repoId: 'repo-1', hostId: null }],
      'repo-2': [{ id: WORKTREE_ID, repoId: 'repo-1', hostId: 'ssh:other-box' }]
    }
  } as unknown as AgentLaunchRouteStore & { repos: unknown[] }
}

describe('launch route transcript readability', () => {
  it('cannot name the connection from the worktree when its rows disagree', () => {
    // The premise of the fallback: this is what returns `undefined`, and `undefined` is not
    // evidence that the transcript is unreadable.
    expect(
      getConnectionIdFromState(storeWithAmbiguousWorktreeRows(null), WORKTREE_ID)
    ).toBeUndefined()
  })

  it('falls back to the local repo when the worktree rows disagree', () => {
    expect(
      buildAgentLaunchRouteInput(storeWithAmbiguousWorktreeRows(null), {
        agent: 'grok',
        workspace: WORKSPACE
      }).nativeChatTranscriptIsLocalReadable
    ).toBe(true)
  })

  it('keeps a remote repo unreadable through the same fallback', () => {
    expect(
      buildAgentLaunchRouteInput(storeWithAmbiguousWorktreeRows('build-box'), {
        agent: 'grok',
        workspace: WORKSPACE
      }).nativeChatTranscriptIsLocalReadable
    ).toBe(false)
  })

  it('has no repo to fall back to when the workspace names none', () => {
    expect(
      buildAgentLaunchRouteInput(storeWithAmbiguousWorktreeRows(null), {
        agent: 'grok',
        workspace: { kind: 'git-worktree', worktreeId: WORKTREE_ID }
      }).nativeChatTranscriptIsLocalReadable
    ).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../shared/constants'
import type { Repo } from '../../../shared/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { AppState } from '@/store/types'
import { getLocalPreflightContext, localPreflightContextKey } from './local-preflight-context'

function makeState(args: {
  repoPath?: string
  worktreePath?: string | null
  repo?: Partial<Repo>
  worktree?: Partial<Worktree>
}): AppState {
  const repoId = 'repo-1'
  const worktreeId = `${repoId}::worktree-1`
  const repos: AppState['repos'] =
    args.repoPath === undefined
      ? []
      : [
          {
            id: repoId,
            path: args.repoPath,
            displayName: repoId,
            badgeColor: 'blue',
            addedAt: 1,
            ...args.repo
          }
        ]
  return {
    activeRepoId: repoId,
    activeWorktreeId: args.worktreePath === undefined ? null : worktreeId,
    repos,
    worktreesByRepo:
      args.worktreePath === undefined
        ? {}
        : {
            [repoId]: [
              {
                id: worktreeId,
                repoId,
                path: args.worktreePath,
                ...args.worktree
              }
            ]
          }
  } as AppState
}

describe('local preflight context', () => {
  it('uses the stable host context for local paths', () => {
    const state = makeState({ repoPath: '/Users/alice/repo' })

    expect(getLocalPreflightContext(state)).toBeUndefined()
    expect(getLocalPreflightContext(state)).toBeUndefined()
    expect(localPreflightContextKey(getLocalPreflightContext(state))).toBe('host')
  })

  it('keys preflight by the focused worktree host over the default host', () => {
    const localFocused: AppState = {
      ...makeState({
        repoPath: '/Users/alice/repo',
        worktreePath: '/Users/alice/repo',
        repo: { executionHostId: 'local' }
      }),
      settings: { ...getDefaultSettings('/tmp'), activeRuntimeEnvironmentId: 'runtime-1' }
    }
    expect(localPreflightContextKey(getLocalPreflightContext(localFocused))).toBe('host')

    const remoteFocused = makeState({
      repoPath: '/srv/repo',
      worktreePath: '/srv/repo',
      repo: { executionHostId: 'runtime:runtime-2' }
    })
    expect(getLocalPreflightContext(remoteFocused)?.runtimeContextKey).toMatch(
      /^runtime:runtime-2#\d+$/
    )
  })
})

import { describe, expect, it, vi } from 'vitest'
import {
  buildMobileSourceControlPrimaryAction,
  type MobileSourceControlPrimaryActionArgs,
  type MobileSourceControlPrimaryActionHandlers
} from './mobile-source-control-primary-action'
import type { MobileGitStatusResult } from './mobile-git-status'

function handlers(): MobileSourceControlPrimaryActionHandlers {
  return {
    commit: vi.fn(async () => true),
    stageAll: vi.fn(async () => undefined),
    runActionSheetGitSequence: vi.fn(async () => undefined),
    runActionSheetGitSync: vi.fn(async () => undefined)
  }
}

function status(overrides: Partial<MobileGitStatusResult> = {}): MobileGitStatusResult {
  return {
    entries: [],
    conflictOperation: 'unknown',
    branch: 'feature',
    head: 'abc123',
    upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 },
    ...overrides
  }
}

function args(overrides: Partial<MobileSourceControlPrimaryActionArgs> = {}) {
  return {
    status: status(),
    hasUnresolvedConflicts: false,
    stageablePaths: [],
    stagedCount: 0,
    unstagedCount: 0,
    commitMessage: '',
    busyAction: null,
    openingPath: null,
    openingBranchPath: null,
    branchCompareResult: null,
    handlers: handlers(),
    ...overrides
  }
}

function primaryAction(overrides: Partial<MobileSourceControlPrimaryActionArgs> = {}) {
  return buildMobileSourceControlPrimaryAction(args(overrides))
}

const unpublished = { hasUpstream: false, ahead: 0, behind: 0 }

describe('buildMobileSourceControlPrimaryAction', () => {
  it.each<[string, Partial<MobileSourceControlPrimaryActionArgs>, string, 'stageAll' | 'commit']>([
    [
      'selects Stage All for unstaged work and dispatches the stage runner',
      { stageablePaths: ['a.ts'], unstagedCount: 1 },
      'Stage All',
      'stageAll'
    ],
    [
      'selects Commit for staged work with a message and dispatches commit',
      { stagedCount: 1, commitMessage: 'Ship it' },
      'Commit',
      'commit'
    ]
  ])('%s', (_name, overrides, label, runner) => {
    const h = handlers()
    const action = primaryAction({ ...overrides, handlers: h })
    expect(action.label).toBe(label)
    expect(action.disabled).toBe(false)
    action.onPress()
    expect(h[runner]).toHaveBeenCalledTimes(1)
  })

  it('selects Publish Branch only when a current branch exists', () => {
    expect(primaryAction({ status: status({ upstreamStatus: unpublished }) }).label).toBe(
      'Publish Branch'
    )
    const detached = primaryAction({
      status: status({ branch: undefined, upstreamStatus: unpublished })
    })
    expect(detached.label).toBe('Commit')
    expect(detached.disabled).toBe(true)
  })

  it('dispatches force push with lease when the shared decision requires it', () => {
    const h = handlers()
    const action = buildMobileSourceControlPrimaryAction(
      args({
        status: status({
          upstreamStatus: {
            hasUpstream: true,
            ahead: 10,
            behind: 2,
            behindCommitsArePatchEquivalent: true
          }
        }),
        branchCompareResult: {
          entries: [],
          summary: {
            status: 'ready',
            errorMessage: undefined,
            baseRef: 'main',
            baseOid: 'base',
            compareRef: 'HEAD',
            changedFiles: 0,
            commitsAhead: 3,
            headOid: 'abc',
            mergeBase: 'def'
          }
        },
        handlers: h
      })
    )
    expect(action.label).toBe('Force Push')
    expect(action.requiresForceWithLease).toBe(true)
    action.onPress()
    expect(h.runActionSheetGitSequence).toHaveBeenCalledWith('force-push', [
      { method: 'git.push', params: { forceWithLease: true } }
    ])
  })

  const resolving = {
    status: status({ conflictOperation: 'merge' }),
    stagedCount: 1,
    commitMessage: 'Resolve'
  }

  it('disables the button for unresolved entries even during a conflict operation', () => {
    const action = primaryAction({ ...resolving, hasUnresolvedConflicts: true })
    expect(action.label).toBe('Commit')
    expect(action.disabled).toBe(true)
    expect(action.accessibilityHint).toBe('Resolve conflicts before committing.')
  })

  it('does not block solely because a conflict operation exists without unresolved entries', () => {
    expect(primaryAction({ ...resolving, hasUnresolvedConflicts: false }).disabled).toBe(false)
  })
})

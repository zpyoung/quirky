import { vi } from 'vitest'

/** `expo-router` as the runners' route handoff reads it; no case here presses a target. */
export function inertExpoRouter() {
  const ignore = () => undefined
  return {
    useRouter: () => ({
      back: ignore,
      push: ignore,
      replace: ignore,
      navigate: ignore,
      dismissTo: ignore,
      prefetch: ignore,
      canGoBack: () => false,
      setParams: ignore
    })
  }
}

/** Runner params for a clean worktree; a case overrides what it drives. */
export function idleRunnerParams() {
  return {
    hostId: 'host-a',
    worktreeId: 'wt-1',
    status: null,
    branchLabel: 'main',
    commitMessage: '',
    stagedEntries: [],
    generatingMessage: false,
    stageablePaths: [],
    unstageablePaths: [],
    sendGitRequest: vi.fn(),
    sendCommitRequest: vi.fn(),
    runGitSyncSteps: vi.fn(),
    loadStatus: vi.fn().mockResolvedValue(true),
    setBusyAction: vi.fn(),
    setActionError: vi.fn(),
    setCommitMessage: vi.fn(),
    setGeneratingMessage: vi.fn(),
    setShowActionSheet: vi.fn(),
    setLocalBranches: vi.fn(),
    setShowBranchPicker: vi.fn(),
    setCreatedPrUrl: vi.fn(),
    setCreatedPrWarning: vi.fn(),
    recordCommitFailure: vi.fn()
  }
}

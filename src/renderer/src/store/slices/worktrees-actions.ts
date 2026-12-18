import type { ExecutionHostId } from '../../../../shared/execution-host'
import type {
  LocalModuleActionLease,
  LocalModuleLifecycle
} from '../../../../shared/local-modules/lifecycle'
import type { WorktreeSliceGet, WorktreeSliceSet } from './worktrees/listing/worktree-slice-types'
import {
  createAllWorktrees,
  createGetKnownWorktreeById,
  createPurgeWorktreeTerminalState,
  createSetRenamingWorktreeId
} from './worktrees/session/worktree-slice-lookups'
import type { WorktreeSlice } from './worktree-helpers'

/** Installed collaborators; the store handles stay behind them so revisions never fork the store. */
export type WorktreeActionOwner = {
  get: WorktreeSliceGet
  set: WorktreeSliceSet
}

type Actions = {
  setRenamingWorktreeId: (
    owner: WorktreeActionOwner,
    lease: LocalModuleActionLease,
    ...args: Parameters<WorktreeSlice['setRenamingWorktreeId']>
  ) => ReturnType<WorktreeSlice['setRenamingWorktreeId']>
  allWorktrees: (
    owner: WorktreeActionOwner,
    lease: LocalModuleActionLease
  ) => ReturnType<WorktreeSlice['allWorktrees']>
  getKnownWorktreeById: (
    owner: WorktreeActionOwner,
    lease: LocalModuleActionLease,
    worktreeId: string,
    executionHostId?: ExecutionHostId
  ) => ReturnType<WorktreeSlice['getKnownWorktreeById']>
  purgeWorktreeTerminalState: (
    owner: WorktreeActionOwner,
    lease: LocalModuleActionLease,
    ...args: Parameters<WorktreeSlice['purgeWorktreeTerminalState']>
  ) => ReturnType<WorktreeSlice['purgeWorktreeTerminalState']>
}

const actions: Actions = {
  setRenamingWorktreeId: ({ set, get }, _lease, request) =>
    createSetRenamingWorktreeId(set, get)(request),
  allWorktrees: ({ set, get }) => createAllWorktrees(set, get)(),
  getKnownWorktreeById: ({ set, get }, _lease, worktreeId, executionHostId) =>
    createGetKnownWorktreeById(set, get)(worktreeId, executionHostId),
  purgeWorktreeTerminalState: ({ set, get }, _lease, worktreeTargets) =>
    createPurgeWorktreeTerminalState(set, get)(worktreeTargets)
}

export const localModuleLifecycle: LocalModuleLifecycle<Actions, null> = {
  stateVersion: 1,
  decodeState: (transfer) => {
    // the installed owner keeps the store; there is no generation-local data.
    if (transfer && transfer.value !== null) {
      throw new Error('Incompatible worktree action state')
    }
    return null
  },
  prepare: (state) => ({ actions, snapshot: () => state })
}

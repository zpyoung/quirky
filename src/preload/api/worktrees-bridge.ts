import { ipcRenderer } from 'electron'
import { callOwnRuntime } from './own-runtime-call'
import type { RunApprovedWorktreeSetupResult } from '../../shared/worktree/create-types'
import type {
  WorktreeBaseStatusEvent,
  WorktreeRemoteBranchConflictEvent
} from '../../shared/worktree/base-ref-drift-types'
import type { CreateWorktreeProgressEvent } from '../../shared/worktree/create-types'
import type {
  GitStatusMetadataChangedEvent,
  WorktreeHeadIdentity
} from '../../shared/worktree/types'
import type { PreloadApi } from '../api-types'

export const worktreesApi = {
  list: (args) => ipcRenderer.invoke('worktrees:list', args),
  listRetiredNames: async ({ repoId }) => {
    try {
      const reply = await callOwnRuntime<{
        retiredNamesByRepo: Record<string, string[]>
        retiredNameTiersByRepo: Record<string, number>
      }>('worktree.listRetiredNames', { repo: `id:${repoId}` })
      return {
        names: reply.retiredNamesByRepo[repoId] ?? [],
        exhaustedTiers: reply.retiredNameTiersByRepo[repoId] ?? 0
      }
    } catch (error) {
      // a repo that is gone has retired nothing
      if (error instanceof Error && error.message === 'repo_not_found') {
        return { names: [], exhaustedTiers: 0 }
      }
      throw error
    }
  },

  listDetected: (args) => ipcRenderer.invoke('worktrees:listDetected', args),

  listKnownForExecutionHost: (args) =>
    ipcRenderer.invoke('worktrees:listKnownForExecutionHost', args),

  forgetRemovedForExecutionHost: (args) =>
    ipcRenderer.invoke('worktrees:forgetRemovedForExecutionHost', args),

  cancelListDetected: (args) => ipcRenderer.invoke('worktrees:cancelListDetected', args),

  listAll: () => ipcRenderer.invoke('worktrees:listAll'),

  create: (args) => ipcRenderer.invoke('worktrees:create', args),

  adoptProvisionedRoot: (args) => ipcRenderer.invoke('worktrees:adoptProvisionedRoot', args),

  runApprovedSetup: ({ worktreeId, approvedSetupHash }) =>
    callOwnRuntime<RunApprovedWorktreeSetupResult>('worktree.runApprovedSetup', {
      worktree: `id:${worktreeId}`,
      approvedSetupHash
    }),

  onCreateProgress: (callback: (data: CreateWorktreeProgressEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: CreateWorktreeProgressEvent) =>
      callback(data)
    ipcRenderer.on('createWorktree:progress', listener)
    return () => ipcRenderer.removeListener('createWorktree:progress', listener)
  },

  prefetchCreateBase: async ({ repoId, baseBranch }) => {
    // an optimistic warm-up: the real create awaits the same refresh and reports its failures
    await callOwnRuntime('worktree.prefetchCreateBase', {
      repo: `id:${repoId}`,
      baseBranch
    }).catch(() => undefined)
  },

  resolvePrBase: ({ repoId, ...args }) =>
    callOwnRuntime('worktree.resolvePrBase', { repo: `id:${repoId}`, ...args }),

  resolveMrBase: ({ repoId, ...args }) =>
    callOwnRuntime('worktree.resolveMrBase', { repo: `id:${repoId}`, ...args }),

  previewNestedRemoval: (args) => ipcRenderer.invoke('worktrees:previewNestedRemoval', args),

  remove: (args) => ipcRenderer.invoke('worktrees:remove', args),

  forgetLocal: (args) => ipcRenderer.invoke('worktrees:forgetLocal', args),

  forceDeletePreservedBranch: (args) =>
    ipcRenderer.invoke('worktrees:forceDeletePreservedBranch', args),

  updateMeta: (args) => ipcRenderer.invoke('worktrees:updateMeta', args),

  listLineage: () => callOwnRuntime('worktree.lineageList'),

  updateLineage: async ({ worktreeId, parentWorktreeId, noParent }) => {
    await callOwnRuntime('worktree.set', {
      worktree: `id:${worktreeId}`,
      ...(noParent === true
        ? { noParent: true }
        : parentWorktreeId
          ? { parentWorktree: `id:${parentWorktreeId}` }
          : {})
    })
    // the stored record, which is what the window merges
    const { lineage } =
      await callOwnRuntime<Awaited<ReturnType<PreloadApi['worktrees']['listLineage']>>>(
        'worktree.lineageList'
      )
    return lineage[worktreeId] ?? null
  },

  persistSortOrder: async (args) => {
    await callOwnRuntime('worktree.persistSortOrder', args)
  },

  getBranchRenameFailureOutput: (args) =>
    ipcRenderer.invoke('worktrees:getBranchRenameFailureOutput', args),

  onChanged: (
    callback: (data: {
      repoId: string
      renamed?: { oldWorktreeId: string; newWorktreeId: string }
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { repoId: string; renamed?: { oldWorktreeId: string; newWorktreeId: string } }
    ) => callback(data)
    ipcRenderer.on('worktrees:changed', listener)
    return () => ipcRenderer.removeListener('worktrees:changed', listener)
  },

  onGitStatusMetadataChanged: (
    callback: (data: GitStatusMetadataChangedEvent) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: GitStatusMetadataChangedEvent) =>
      callback(data)
    ipcRenderer.on('worktrees:gitStatusMetadataChanged', listener)
    return () => ipcRenderer.removeListener('worktrees:gitStatusMetadataChanged', listener)
  },

  onHeadIdentitiesChanged: (
    callback: (data: { repoId: string; identities: WorktreeHeadIdentity[] }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { repoId: string; identities: WorktreeHeadIdentity[] }
    ) => callback(data)
    ipcRenderer.on('worktrees:headIdentitiesChanged', listener)
    return () => ipcRenderer.removeListener('worktrees:headIdentitiesChanged', listener)
  },

  onBaseStatus: (callback: (data: WorktreeBaseStatusEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: WorktreeBaseStatusEvent) =>
      callback(data)
    ipcRenderer.on('worktree:baseStatus', listener)
    return () => ipcRenderer.removeListener('worktree:baseStatus', listener)
  },

  onRemoteBranchConflict: (
    callback: (data: WorktreeRemoteBranchConflictEvent) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: WorktreeRemoteBranchConflictEvent) =>
      callback(data)
    ipcRenderer.on('worktree:remoteBranchConflict', listener)
    return () => ipcRenderer.removeListener('worktree:remoteBranchConflict', listener)
  }
} satisfies PreloadApi['worktrees']

import { useCallback } from 'react'
import type { OpenFile } from '@/store/slices/editor'
import type { DiffSection } from '../../diff-section-types'
import type { CombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import {
  readCombinedDiffViewMemory,
  type CombinedDiffViewSuccession
} from './combined-diff-view-cache'

type SectionsOwner = Pick<OpenFile, 'worktreeId' | 'filePath' | 'runtimeEnvironmentId'>

export function getCombinedDiffSectionsOwnerKey(file: SectionsOwner, viewStateKey: string): string {
  return JSON.stringify([
    viewStateKey,
    file.worktreeId,
    file.filePath,
    file.runtimeEnvironmentId ?? null
  ])
}

/**
 * Reads this view's sections so their unsaved edits can outlive a rebuilt list: the mounted ones,
 * or the remembered ones after a remount. Never returns another workspace's or host's sections.
 */
export function useUnsavedCombinedDiffSectionReader({
  file,
  registry,
  succession,
  viewStateKey
}: {
  file: SectionsOwner
  registry: Pick<CombinedDiffSectionLoadRegistry, 'sectionsOwnerKeyRef' | 'sectionsRef'>
  succession?: CombinedDiffViewSuccession
  viewStateKey: string
}): () => readonly DiffSection[] {
  const { filePath, runtimeEnvironmentId, worktreeId } = file
  const { sectionsOwnerKeyRef, sectionsRef } = registry
  const contentKey = succession?.contentKey
  const scopeId = succession?.scopeId
  const isScopeOpen = succession?.isScopeOpen
  return useCallback(() => {
    const ownerKey = getCombinedDiffSectionsOwnerKey(
      { filePath, runtimeEnvironmentId, worktreeId },
      viewStateKey
    )
    if (sectionsOwnerKeyRef.current === ownerKey) {
      return sectionsRef.current
    }
    const memory = readCombinedDiffViewMemory(
      viewStateKey,
      contentKey !== undefined && scopeId !== undefined && isScopeOpen
        ? { worktreeId, succession: { contentKey, scopeId, isScopeOpen } }
        : undefined
    )
    const sameHost =
      !memory?.owner ||
      (memory.owner.runtimeEnvironmentId ?? null) === (runtimeEnvironmentId ?? null)
    return memory?.worktreeId === worktreeId && sameHost ? (memory.view?.sections ?? []) : []
  }, [
    contentKey,
    filePath,
    isScopeOpen,
    runtimeEnvironmentId,
    scopeId,
    sectionsOwnerKeyRef,
    sectionsRef,
    viewStateKey,
    worktreeId
  ])
}

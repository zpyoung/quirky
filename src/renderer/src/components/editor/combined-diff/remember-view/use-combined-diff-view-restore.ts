import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import type { OpenFile } from '@/store/slices/editor'
import type { VirtualizedScrollAnchor } from '@/hooks/useVirtualizedScrollAnchor'
import type { GitStatusEntry } from '../../../../../../shared/git-status-types'
import type { DiffSection } from '../../diff-section-types'
import { buildCombinedGitStatusSignature } from '../resolve-changes/combined-diff-git-status-signature'
import { combinedDiffSectionsMatchEntryMetadata } from '../resolve-changes/combined-diff-section-cache-match'
import { getCombinedDiffFileTreeSectionKey } from '../resolve-changes/combined-diff-section-identity'
import { isCombinedDiffSectionViewed } from '../browse-files/combined-diff-file-tree-filter'
import {
  collectCountedCombinedDiffPasses,
  getCombinedDiffCountingPassKey,
  shouldLoadCombinedDiffOnDemand
} from '../../combined-diff-on-demand-load'
import type { CombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import type { CombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import { clearPendingSectionReloadTimers } from '../load-sections/combined-diff-section-load-registry'
import { combinedDiffViewPreferences } from './combined-diff-view-memory'
import { retainCombinedDiffEntryMetadata } from './retain-combined-diff-entry-metadata'
import { hasUnsavedEdit } from './unsaved-combined-diff-sections'
import { getCombinedDiffSectionsOwnerKey } from './use-unsaved-combined-diff-section-reader'
import {
  claimCombinedDiffView,
  readCombinedDiffViewMemory,
  releaseCombinedDiffView,
  rememberCombinedDiffView,
  type CombinedDiffViewLease,
  type CombinedDiffViewSuccession
} from './combined-diff-view-cache'

export type CombinedDiffViewRestore = {
  invalidateViewStateCache: () => void
  latestDomScrollAnchorRef: React.RefObject<VirtualizedScrollAnchor>
  memoryLeaseRef: React.RefObject<CombinedDiffViewLease | null>
  scrollAnchorRef: React.RefObject<VirtualizedScrollAnchor>
  scrollOffsetRef: React.RefObject<number>
}

export function useCombinedDiffViewRestore({
  entrySet,
  file,
  gitStatusEntries,
  readUnsavedSections,
  registry,
  setGeneration,
  setSectionHeights,
  setSections,
  succession,
  viewStateKey
}: {
  entrySet: CombinedDiffEntrySet
  file: OpenFile
  gitStatusEntries: GitStatusEntry[]
  readUnsavedSections: () => readonly DiffSection[]
  registry: CombinedDiffSectionLoadRegistry
  setGeneration: React.Dispatch<React.SetStateAction<number>>
  setSectionHeights: React.Dispatch<React.SetStateAction<Record<number, number>>>
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
  /** Set for tab-scoped keys so a reopened tab restores the view its closed predecessor left. */
  succession?: CombinedDiffViewSuccession
  viewStateKey: string
}): CombinedDiffViewRestore {
  const { worktreeId } = file
  const ownerKey = JSON.stringify([worktreeId, file.filePath, file.runtimeEnvironmentId ?? null])
  const sourceKey = useMemo(
    () =>
      JSON.stringify([
        file.diffSource,
        file.combinedAreaFilter,
        file.branchCompare,
        file.commitCompare
      ]),
    [file.diffSource, file.combinedAreaFilter, file.branchCompare, file.commitCompare]
  )
  const {
    entries,
    entrySignature,
    hasUncommittedEntriesSnapshot,
    shouldAutoReloadFromGitStatus,
    treeMode
  } = entrySet
  const {
    generationRef,
    deferredLoadRequestsRef,
    loadSchedulerRef,
    loadedIndicesRef,
    loadingIndicesRef,
    reloadTimersRef,
    sectionLoadTokensRef,
    sectionsOwnerKeyRef,
    sectionsRef,
    requestSectionReloadRef,
    supersededLoadIndicesRef
  } = registry
  const sectionsOwnerKey = getCombinedDiffSectionsOwnerKey(file, viewStateKey)

  // Why useState and not `useRef(expr)`: the latter re-reads the cache on every render and
  // throws the result away, and an anchor seeds legitimately to null so a nullish guard would keep
  // re-reading. useState's initializer runs once without writing a ref during render.
  const [restoreSeed] = useState<{ offset: number; anchor: VirtualizedScrollAnchor }>(() => {
    // Why: preview the inherited view here — the claim below moves it only after this first render seeds the virtualizer.
    const memory = readCombinedDiffViewMemory(
      viewStateKey,
      succession ? { worktreeId, succession } : undefined
    )
    return { offset: memory?.scrollTop ?? 0, anchor: memory?.scrollAnchor ?? null }
  })
  const scrollOffsetRef = useRef(restoreSeed.offset)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(restoreSeed.anchor)
  const latestDomScrollAnchorRef = useRef<VirtualizedScrollAnchor>(restoreSeed.anchor)

  // Why: keep above CombinedDiffViewer's persist/scroll hooks so the lease exists before their effects write.
  const memoryLeaseRef = useRef<CombinedDiffViewLease | null>(null)
  const successionContentKey = succession?.contentKey
  const successionScopeId = succession?.scopeId
  const isSuccessionScopeOpen = succession?.isScopeOpen
  useLayoutEffect(() => {
    const lease = claimCombinedDiffView(
      viewStateKey,
      worktreeId,
      successionContentKey !== undefined && successionScopeId !== undefined && isSuccessionScopeOpen
        ? {
            contentKey: successionContentKey,
            scopeId: successionScopeId,
            isScopeOpen: isSuccessionScopeOpen
          }
        : undefined,
      { rootPath: file.filePath, runtimeEnvironmentId: file.runtimeEnvironmentId }
    )
    memoryLeaseRef.current = lease
    return () => releaseCombinedDiffView(lease)
  }, [
    file.filePath,
    file.runtimeEnvironmentId,
    isSuccessionScopeOpen,
    successionContentKey,
    successionScopeId,
    viewStateKey,
    worktreeId
  ])

  // Why: tab/worktree switches unmount this viewer; cache by pane key so remount restores sections+scroll before repaint.
  const initializedEntryStateRef = useRef<{
    viewStateKey: string
    ownerKey: string
    sourceKey: string
    entrySet: CombinedDiffEntrySet
  } | null>(null)
  useLayoutEffect(() => {
    const initializedEntryState = initializedEntryStateRef.current
    // Fresh live arrays can change submodule admission without changing the cache signature.
    if (
      initializedEntryState?.viewStateKey === viewStateKey &&
      initializedEntryState.ownerKey === ownerKey &&
      initializedEntryState.sourceKey === sourceKey &&
      initializedEntryState.entrySet.entrySignature === entrySignature &&
      initializedEntryState.entrySet.hasUncommittedEntriesSnapshot ===
        hasUncommittedEntriesSnapshot &&
      (!shouldAutoReloadFromGitStatus || initializedEntryState.entrySet.entries === entries)
    ) {
      return
    }
    initializedEntryStateRef.current = {
      viewStateKey,
      ownerKey,
      sourceKey,
      entrySet
    }
    // Why before the owner moves: until then the reader can still tell whose sections are mounted.
    const unsavedSections = new Map(
      readUnsavedSections()
        .filter(hasUnsavedEdit)
        .map((section) => [section.key, section])
    )
    sectionsOwnerKeyRef.current = sectionsOwnerKey
    let requiresFreshSections =
      initializedEntryState?.viewStateKey === viewStateKey &&
      (initializedEntryState.ownerKey !== ownerKey || initializedEntryState.sourceKey !== sourceKey)
    if (
      initializedEntryState?.viewStateKey === viewStateKey &&
      initializedEntryState.ownerKey === ownerKey &&
      initializedEntryState.sourceKey === sourceKey &&
      initializedEntryState.entrySet.shouldAutoReloadFromGitStatus &&
      shouldAutoReloadFromGitStatus
    ) {
      const retained = retainCombinedDiffEntryMetadata({
        entrySet,
        previousEntrySet: initializedEntryState.entrySet,
        sections: sectionsRef.current
      })
      if (retained) {
        if (retained.sections !== sectionsRef.current) {
          sectionsRef.current = retained.sections
          setSections(retained.sections)
        }
        for (const index of retained.changedIndices) {
          if (loadedIndicesRef.current.has(index) || loadingIndicesRef.current.has(index)) {
            requestSectionReloadRef.current(index)
          }
        }
        return
      }
      requiresFreshSections = true
    }
    deferredLoadRequestsRef.current.clear()
    const memory = readCombinedDiffViewMemory(viewStateKey)
    const cached = requiresFreshSections ? undefined : memory?.view
    const canRestoreSnapshotSectionsByKey =
      hasUncommittedEntriesSnapshot &&
      cached !== undefined &&
      combinedDiffSectionsMatchEntryMetadata({
        entries,
        sections: cached.sections,
        treeMode
      })
    const canRestoreCachedSections =
      cached &&
      (cached.entrySignature === entrySignature || canRestoreSnapshotSectionsByKey) &&
      (!shouldAutoReloadFromGitStatus ||
        (cached.gitStatusSignature ?? '') ===
          buildCombinedGitStatusSignature(cached.sections, gitStatusEntries)) &&
      (cached.sections.length > 0 || entries.length === 0)
    if (canRestoreCachedSections && cached) {
      const collapsedPreference = combinedDiffViewPreferences.collapsed
      const restoredSections =
        collapsedPreference === null
          ? cached.sections
          : cached.sections.map((section) => ({
              ...section,
              collapsed: collapsedPreference
            }))
      sectionsRef.current = restoredSections
      setSections(restoredSections)
      setSectionHeights(cached.sectionHeights)
      loadedIndicesRef.current = new Set(
        cached.loadedIndices.filter((index) => {
          const section = restoredSections[index]
          return section !== undefined && isCombinedDiffSectionViewed(section)
        })
      )
      loadingIndicesRef.current.clear()
      scrollOffsetRef.current = memory?.scrollTop ?? 0
      scrollAnchorRef.current = memory?.scrollAnchor ?? null
      latestDomScrollAnchorRef.current = scrollAnchorRef.current
      return
    }

    scrollOffsetRef.current = memory?.scrollTop ?? 0
    scrollAnchorRef.current = memory?.scrollAnchor ?? null
    latestDomScrollAnchorRef.current = scrollAnchorRef.current
    // Why: separates "this row is uncounted" from "this pass skipped counting",
    // which decides whether an uncounted row is cheap. Per pass, not per view:
    // `all` mode merges passes that fail independently, so a counted branch row
    // must not vouch for an uncommitted pass that counted nothing.
    const countedPasses = collectCountedCombinedDiffPasses(entries)
    const unsavedIndices: number[] = []
    const rebuiltSections = entries.map((entry, index): DiffSection => {
      const key = getCombinedDiffFileTreeSectionKey(treeMode, entry)
      const unsavedSection = unsavedSections.get(key)
      if (unsavedSection) {
        unsavedIndices.push(index)
        return {
          ...unsavedSection,
          status: entry.status,
          oldPath: entry.oldPath,
          added: entry.added,
          removed: entry.removed
        }
      }
      const loadOnDemand = shouldLoadCombinedDiffOnDemand({
        added: 'added' in entry ? entry.added : undefined,
        removed: 'removed' in entry ? entry.removed : undefined,
        path: entry.path,
        area: 'area' in entry ? entry.area : undefined,
        submodule: 'submodule' in entry ? entry.submodule : undefined,
        hasCountedSiblings: countedPasses.has(getCombinedDiffCountingPassKey(entry))
      })
      return {
        key,
        path: entry.path,
        status: entry.status,
        area: 'area' in entry ? entry.area : undefined,
        oldPath: entry.oldPath,
        added: 'added' in entry ? entry.added : undefined,
        removed: 'removed' in entry ? entry.removed : undefined,
        originalContent: '',
        modifiedContent: '',
        collapsed: combinedDiffViewPreferences.collapsed ?? false,
        loading: !loadOnDemand,
        loadOnDemand,
        error: undefined,
        dirty: false,
        diffResult: null,
        largeDiffRenderLimit: null
      }
    })
    sectionsRef.current = rebuiltSections
    setSections(rebuiltSections)
    setSectionHeights({})
    loadedIndicesRef.current = new Set(unsavedIndices)
    loadingIndicesRef.current.clear()
    sectionLoadTokensRef.current.clear()
    supersededLoadIndicesRef.current.clear()
    clearPendingSectionReloadTimers(reloadTimersRef.current)
    loadSchedulerRef.current.reset()
    generationRef.current += 1
    setGeneration((prev) => prev + 1)
  }, [
    entries,
    entrySet,
    entrySignature,
    generationRef,
    deferredLoadRequestsRef,
    gitStatusEntries,
    hasUncommittedEntriesSnapshot,
    loadSchedulerRef,
    loadedIndicesRef,
    loadingIndicesRef,
    readUnsavedSections,
    reloadTimersRef,
    sectionLoadTokensRef,
    sectionsOwnerKey,
    sectionsOwnerKeyRef,
    sectionsRef,
    requestSectionReloadRef,
    supersededLoadIndicesRef,
    setGeneration,
    setSectionHeights,
    setSections,
    shouldAutoReloadFromGitStatus,
    treeMode,
    ownerKey,
    sourceKey,
    viewStateKey
  ])

  const invalidateViewStateCache = useCallback((): void => {
    const unsavedSections = sectionsRef.current.filter(hasUnsavedEdit)
    rememberCombinedDiffView(memoryLeaseRef.current, {
      view:
        unsavedSections.length === 0
          ? undefined
          : {
              // Why empty: no list matches it, so a remount rebuilds and only carries these edits over.
              entrySignature: '',
              gitStatusSignature: '',
              sections: unsavedSections,
              sectionHeights: {},
              loadedIndices: []
            }
    })
  }, [sectionsRef])

  return {
    invalidateViewStateCache,
    latestDomScrollAnchorRef,
    memoryLeaseRef,
    scrollAnchorRef,
    scrollOffsetRef
  }
}

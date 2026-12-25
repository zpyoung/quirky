import type { CitedDiffTarget } from '../../../shared/plugins/source-citations'
import { useAppStore } from '@/store'
import { detectLanguage } from './language-detect'
import { joinPath } from './path'
import { revealWorkspaceSurface } from './workspace-surface-reveal'

/** Opens the diff that holds a cited place, at its line and on its side. */
export function openCitedDiff(target: CitedDiffTarget): void {
  const { worktreeId, worktreePath, path, diff, side, line } = target
  const store = useAppStore.getState()
  revealWorkspaceSurface(store, worktreeId)
  const language = detectLanguage(path)
  const filePath = joinPath(worktreePath, path)
  const entry = { path, status: 'modified' as const }
  if (diff.kind === 'commit') {
    const { commit, parent } = diff
    const compare = {
      commitOid: commit,
      parentOid: parent,
      compareRef: commit.slice(0, 7),
      baseRef: parent?.slice(0, 7) ?? ''
    }
    store.openCommitDiff(worktreeId, worktreePath, entry, compare, language)
  } else if (diff.kind === 'range') {
    const { base, head } = diff
    const compare = {
      baseRef: base.slice(0, 7),
      baseOid: base,
      compareRef: head.slice(0, 7),
      headOid: head,
      mergeBase: base
    }
    store.openBranchDiff(worktreeId, worktreePath, entry, compare, language)
  } else {
    store.openDiff(worktreeId, filePath, path, language, diff.kind === 'staged')
  }
  const { activeFileId } = useAppStore.getState()
  if (activeFileId) {
    store.setPendingEditorReveal({
      filePath,
      fileId: activeFileId,
      line,
      column: 1,
      matchLength: 0,
      diffSide: side
    })
  }
}

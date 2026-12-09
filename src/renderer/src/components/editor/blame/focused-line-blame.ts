import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { GitBlameCommit } from '../../../../../shared/git-blame-types'
import type { RuntimeGitContext } from '@/runtime/runtime-git-client-context'

export type LineBlame = { kind: 'commit'; commit: GitBlameCommit } | { kind: 'uncommitted' }
export type FocusedLineBlame = {
  ownerId: string
  fileId: string
  line: LineBlame | null
  git: RuntimeGitContext | null
}

export const focusedLineBlame = createStore<FocusedLineBlame | null>(() => null)

export function useFocusedLineBlame(): FocusedLineBlame | null {
  return useStore(focusedLineBlame)
}

export function publishLineBlame(next: FocusedLineBlame): void {
  const current = focusedLineBlame.getState()
  if (
    current?.ownerId === next.ownerId &&
    current.fileId === next.fileId &&
    current.git === next.git &&
    current.line?.kind === next.line?.kind &&
    (current.line?.kind !== 'commit' ||
      (next.line?.kind === 'commit' && current.line.commit === next.line.commit))
  ) {
    return
  }
  focusedLineBlame.setState(next, true)
}

import { createStore } from 'zustand/vanilla'
import { useSyncExternalStore } from 'react'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'

// Renderer-only selection. Avatar is never a persisted tool tab or a terminal entity.
const selectionStore = createStore<{
  enabled: boolean
  toolsEnabled: boolean
  selected: boolean | null
  originalGroupId: string | null
}>(() => ({ enabled: false, toolsEnabled: true, selected: null, originalGroupId: null }))

export const useFloatingAvatarSelection = Object.assign(
  () =>
    useSyncExternalStore(
      selectionStore.subscribe,
      selectionStore.getState,
      selectionStore.getInitialState
    ),
  selectionStore
)

export function selectFloatingAvatar(): void {
  useFloatingAvatarSelection.setState({ selected: true })
}

export function activateFloatingTool(worktreeId: string, groupId: string): void {
  const projection = useFloatingAvatarSelection.getState()
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID && groupId === projection.originalGroupId) {
    useFloatingAvatarSelection.setState({ selected: false })
  }
}

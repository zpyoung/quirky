import type { UISlice } from '@/store/slices/ui'
import type { AppState } from '@/store/types'

export type WorktreeCreationSurfaceInput = {
  activeView: UISlice['activeView']
  activePendingCreationId: string | null
  hasActivePendingCreation: boolean
}

export function shouldShowWorktreeCreationSurface({
  activeView,
  activePendingCreationId,
  hasActivePendingCreation
}: WorktreeCreationSurfaceInput): boolean {
  return activeView === 'terminal' && activePendingCreationId !== null && hasActivePendingCreation
}

export function selectWorktreeCreationSurfaceShown(
  state: Pick<AppState, 'activeView' | 'activePendingCreationId' | 'pendingWorktreeCreations'>
): boolean {
  const { activeView, activePendingCreationId } = state
  return shouldShowWorktreeCreationSurface({
    activeView,
    activePendingCreationId,
    hasActivePendingCreation:
      activePendingCreationId !== null &&
      state.pendingWorktreeCreations[activePendingCreationId] !== undefined
  })
}

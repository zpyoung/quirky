import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openPluginSearchResult, type PluginSearchResult } from '@/lib/open-plugin-search-result'
import { closeAgentBoardOverPaletteTarget } from './worktree-jump-palette-agent-board'
import { skipPaletteExitAnimation } from './worktree-jump-palette-exit-animation'
import type { WorktreeJumpPaletteLocalState } from './use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteStoreState } from './use-worktree-jump-palette-store-state'

type Input = Pick<
  WorktreeJumpPaletteStoreState,
  'workspaces' | 'closeModal' | 'recordFeatureInteraction'
> &
  Pick<WorktreeJumpPaletteLocalState, 'skipRestoreFocusRef' | 'setSelectedItemId'>

export function useWorktreeJumpPalettePluginSelection({
  workspaces,
  closeModal,
  recordFeatureInteraction,
  skipRestoreFocusRef,
  setSelectedItemId
}: Input) {
  return useCallback(
    (result: PluginSearchResult) => {
      const outcome = openPluginSearchResult(result, workspaces)
      if (outcome !== 'opened') {
        toast.error(
          outcome === 'no-workspace'
            ? translate(
                'worktreeJumpPalette.pluginSearchNeedsWorkspace',
                'Open a workspace on {{value0}} first, then try again.',
                { value0: result.hostLabel }
              )
            : translate(
                'worktreeJumpPalette.pluginSearchUnavailable',
                '{{value0}} can no longer open this result.',
                { value0: result.source.pluginName }
              )
        )
        return
      }
      skipRestoreFocusRef.current = true
      skipPaletteExitAnimation()
      closeModal()
      closeAgentBoardOverPaletteTarget()
      setSelectedItemId('')
      recordFeatureInteraction('cmd-j')
    },
    [workspaces, closeModal, recordFeatureInteraction, skipRestoreFocusRef, setSelectedItemId]
  )
}

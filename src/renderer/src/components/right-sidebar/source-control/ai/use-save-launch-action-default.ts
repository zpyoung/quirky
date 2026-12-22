import { useCallback } from 'react'
import { useAppStore } from '@/store'
import type { SourceControlAiWriteTarget } from '../../../../../../shared/source-control-ai-recipe-save'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '../../../../../../shared/source-control-ai-actions'
import { saveSourceControlAiActionRecipeForTarget } from './recipe-persistence'

/** Saves a launch recipe as the default for the whole app or one repo. */
export function useSaveLaunchActionDefault() {
  const updateSettings = useAppStore((s) => s.updateSettings)
  const updateRepo = useAppStore((s) => s.updateRepo)
  return useCallback(
    (
      target: SourceControlAiWriteTarget,
      actionId: SourceControlLaunchActionId,
      recipe: SourceControlActionRecipe
    ): Promise<void> =>
      saveSourceControlAiActionRecipeForTarget({
        getStoreState: useAppStore.getState,
        updateSettings,
        updateRepo,
        target,
        actionId,
        recipe
      }),
    [updateRepo, updateSettings]
  )
}

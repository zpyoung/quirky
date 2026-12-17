import { createLocalModuleLifecycle } from '../../../../shared/local-modules/lifecycle'
import { localModuleLifecycle } from '../slices/terminals-actions'
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from './terminal-state'

export function createTerminalTabPresentationActions(
  set: TerminalStoreSet,
  get: TerminalStoreGet
): Pick<
  TerminalSlice,
  | 'updateTabTitle'
  | 'updateTabTitles'
  | 'setAiVaultTabTitle'
  | 'setGeneratedTabTitleFromAgentPrompt'
  | 'setGeneratedTabTitlesFromAgentPrompts'
  | 'clearTabLaunchAgent'
  | 'setRuntimePaneTitle'
  | 'clearRuntimePaneTitle'
> {
  const { bind, runtime } = createLocalModuleLifecycle({ set, get }, localModuleLifecycle)
  const localModules: unknown = Reflect.get(globalThis, '__quirkyLocalModules')
  if (
    typeof localModules === 'object' &&
    localModules !== null &&
    'registerState' in localModules &&
    typeof localModules.registerState === 'function'
  ) {
    localModules.registerState('src/renderer/src/store/slices/terminals-actions.ts', runtime)
  }

  return {
    updateTabTitle: bind((a) => a.updateTabTitle),
    updateTabTitles: bind((a) => a.updateTabTitles),
    setAiVaultTabTitle: bind((a) => a.setAiVaultTabTitle),
    setGeneratedTabTitleFromAgentPrompt: bind((a) => a.setGeneratedTabTitleFromAgentPrompt),
    setGeneratedTabTitlesFromAgentPrompts: bind((a) => a.setGeneratedTabTitlesFromAgentPrompts),
    clearTabLaunchAgent: bind((a) => a.clearTabLaunchAgent),
    setRuntimePaneTitle: bind((a) => a.setRuntimePaneTitle),
    clearRuntimePaneTitle: bind((a) => a.clearRuntimePaneTitle)
  }
}

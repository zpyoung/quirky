import type { StateCreator } from 'zustand'
import { createLocalModuleLifecycle } from '../../../../shared/local-modules/lifecycle'
import type { AppState } from '../types'
import type { TabsSlice } from './tabs/tabs-slice-contract'
import { createTabsSlice as createBaseTabsSlice } from './tabs/create-tabs-slice'
import { localModuleLifecycle } from './tabs-actions'

export type {
  TabSplitDirection,
  TabSplitTarget,
  TabsSlice,
  TabsSliceGet,
  TabsSliceSet
} from './tabs/tabs-slice-contract'
export { findSiblingGroupId } from '../../../../shared/workspace-layout/tab-group-layout-tree'
export {
  type WorktreeTabModelReconciliation,
  projectWorktreeTabModelReconciliation
} from './tabs/tabs-reconciliation'

/** The tabs slice, with its label, color and pin actions behind a replaceable lifecycle owner. */
export const createTabsSlice: StateCreator<AppState, [], [], TabsSlice> = (set, get, api) => {
  const { bind, runtime } = createLocalModuleLifecycle({ get, set }, localModuleLifecycle)
  const localModules: unknown = Reflect.get(globalThis, '__quirkyLocalModules')
  if (
    typeof localModules === 'object' &&
    localModules !== null &&
    'registerState' in localModules &&
    typeof localModules.registerState === 'function'
  ) {
    localModules.registerState('src/renderer/src/store/slices/tabs-actions.ts', runtime)
  }

  return {
    ...createBaseTabsSlice(set, get, api),
    setTabLabel: bind((actions) => actions.setTabLabel),
    setTabCustomLabel: bind((actions) => actions.setTabCustomLabel),
    setUnifiedTabColor: bind((actions) => actions.setUnifiedTabColor),
    pinTab: bind((actions) => actions.pinTab),
    unpinTab: bind((actions) => actions.unpinTab)
  }
}

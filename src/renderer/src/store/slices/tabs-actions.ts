import type {
  LocalModuleActionLease,
  LocalModuleLifecycle
} from '../../../../shared/local-modules/lifecycle'
import { createTabsLabelActions } from './tabs/tabs-label-actions'
import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs/tabs-slice-contract'

/** Installed collaborators; host mirroring and the layout owner stay reached through them. */
export type TabsActionOwner = {
  get: TabsSliceGet
  set: TabsSliceSet
}

type Delegated = Pick<
  TabsSlice,
  'setTabLabel' | 'setTabCustomLabel' | 'setUnifiedTabColor' | 'pinTab' | 'unpinTab'
>

type WithOwner<Fn> = Fn extends (...args: infer Args) => infer Result
  ? (owner: TabsActionOwner, lease: LocalModuleActionLease, ...args: Args) => Result
  : never

type Actions = { [Name in keyof Delegated]: WithOwner<Delegated[Name]> }

// the factory is stateless for these actions, so one instance per owner is enough
const delegates = new WeakMap<TabsActionOwner, Delegated>()

function delegateFor(owner: TabsActionOwner): Delegated {
  let delegate = delegates.get(owner)
  if (!delegate) {
    delegate = createTabsLabelActions(owner.set, owner.get)
    delegates.set(owner, delegate)
  }
  return delegate
}

const actions: Actions = {
  setTabLabel: (owner, _lease, tabId, label) => delegateFor(owner).setTabLabel(tabId, label),
  setTabCustomLabel: (owner, _lease, tabId, label, opts) =>
    delegateFor(owner).setTabCustomLabel(tabId, label, opts),
  setUnifiedTabColor: (owner, _lease, tabId, color, opts) =>
    delegateFor(owner).setUnifiedTabColor(tabId, color, opts),
  pinTab: (owner, _lease, tabId, opts) => delegateFor(owner).pinTab(tabId, opts),
  unpinTab: (owner, _lease, tabId, opts) => delegateFor(owner).unpinTab(tabId, opts)
}

export const localModuleLifecycle: LocalModuleLifecycle<Actions, null> = {
  stateVersion: 1,
  decodeState: (transfer) => {
    // the installed owner keeps the store and host mirroring; there is no generation-local data.
    if (transfer && transfer.value !== null) {
      throw new Error('Incompatible tabs action state')
    }
    return null
  },
  prepare: (state) => ({ actions, snapshot: () => state })
}

import { isDeepStrictEqual } from 'node:util'
import type { OnboardingState } from '../../shared/onboarding-state-types'
import type { PersistedUIState } from '../../shared/persisted-ui-state-types'
import { selectImportedStillAtDefault } from '../local-modules/services/import-settings-fill-service'
import type { Store } from '../persistence/loading-store/store'
import { pickPrevious } from './pick-previous'
import type { ImportPlan } from './plan'

export type InterfaceDefaults = {
  /** As `getUI()` reports them, so a normalized default does not look like a choice. */
  ui: PersistedUIState
  onboarding: OnboardingState
}

// each group is one choice split over several keys, and `updateUI` derives some from the others
const LINKED_UI_KEYS: readonly (readonly (keyof PersistedUIState)[])[] = [
  ['workspaceHostScope', 'visibleWorkspaceHostIds'],
  [
    'workspaceActivityWindow',
    'workspaceActivityCustomDays',
    'hideSleepingWorkspaces',
    'showSleepingWorkspaces',
    'showInactiveWorkspaces'
  ]
]

// the step number only means something with its own flow version
const LINKED_ONBOARDING_KEYS: readonly (readonly (keyof OnboardingState)[])[] = [
  ['flowVersion', 'closedAt', 'outcome', 'lastCompletedStep']
]

/** Picks the values still at their default; a linked group is filled only when all of it is. */
function selectFill<T extends object>(
  imported: Partial<T>,
  current: T,
  defaults: T,
  linkedKeys: readonly (readonly (keyof T)[])[]
): Partial<T> {
  const fill = selectImportedStillAtDefault(imported, current, defaults)
  for (const group of linkedKeys) {
    if (group.some((key) => !isDeepStrictEqual(current[key], defaults[key]))) {
      for (const key of group) {
        delete fill[key]
      }
    }
  }
  return fill
}

/** Fills in the imported interface state and onboarding only where Quirky's value is still the default. */
export function applyInterfaceState(
  store: Pick<Store, 'getOnboarding' | 'getUI' | 'updateOnboarding' | 'updateUI'>,
  plan: Pick<ImportPlan, 'onboarding' | 'ui'>,
  defaults: InterfaceDefaults,
  undo: (() => void)[],
  record: (domain: string, id: string) => void
): void {
  if (plan.ui !== null) {
    const current = store.getUI()
    const fill = selectFill(plan.ui, current, defaults.ui, LINKED_UI_KEYS)
    const previous = pickPrevious(current, fill)
    store.updateUI(fill)
    undo.push(() => store.updateUI(previous))
    record('ui', 'ui')
  }
  if (plan.onboarding !== null) {
    const current = store.getOnboarding()
    const fill = selectFill(plan.onboarding, current, defaults.onboarding, LINKED_ONBOARDING_KEYS)
    const previous = pickPrevious(current, fill)
    store.updateOnboarding(fill)
    undo.push(() => store.updateOnboarding(previous))
    record('onboarding', 'onboarding')
  }
}

import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { SORT_OPTIONS } from './sidebar-workspace-option-items'
import type { SortBy } from '../../../../shared/sidebar-list/smart-sort'
import { resolveWindowWorkspaceViewFromState } from './workspace-views/workspace-view-window-resolution'
import { useWorkspaceViewWindowStore } from './workspace-views/workspace-view-window-store'

const MANUAL_SORT_SWITCH_TOAST_ID = 'sidebar-manual-sort-switch'

type ShownSort = {
  sortBy: SortBy
  setSortBy: (sortBy: SortBy) => void
  onChange: (listener: () => void) => () => void
}

/** The sort this window's lists follow: a saved view's own, or the shared one All and Attention use. */
function readShownSort(): ShownSort {
  const { kind, viewId, sortBy } = resolveWindowWorkspaceViewFromState(useAppStore.getState())
  if (kind !== 'saved') {
    return {
      sortBy,
      setSortBy: useAppStore.getState().setSortBy,
      onChange: (listener) =>
        useAppStore.subscribe((state, prev) => {
          if (state.sortBy !== prev.sortBy) {
            listener()
          }
        })
    }
  }
  return {
    sortBy,
    setSortBy: (next) => {
      const { drafts, setDraft } = useWorkspaceViewWindowStore.getState()
      setDraft(viewId, { ...drafts[viewId], sortBy: next })
    },
    onChange: (listener) =>
      useWorkspaceViewWindowStore.subscribe((state, prev) => {
        if (state.drafts[viewId]?.sortBy !== prev.drafts[viewId]?.sortBy) {
          listener()
        }
      })
  }
}

// Why: a drop that reorders must switch to Manual so the placement sticks; say so, since it changes a setting.
export function switchSortToManualAfterDrop(): void {
  const { sortBy: previousSortBy, setSortBy, onChange } = readShownSort()
  if (previousSortBy === 'manual') {
    return
  }
  setSortBy('manual')

  // Why: any later sort change makes "Back to …" stale, so retire the toast instead of letting it clobber that choice.
  let retired = false
  const retire = (): void => {
    retired = true
    unsubscribe()
  }
  const unsubscribe = onChange(() => {
    retire()
    toast.dismiss(MANUAL_SORT_SWITCH_TOAST_ID)
  })
  const previousLabel = SORT_OPTIONS.find((option) => option.id === previousSortBy)?.label
  toast.info(
    translate('auto.components.sidebar.manualSortSwitch.title', 'Sort changed to Manual'),
    {
      id: MANUAL_SORT_SWITCH_TOAST_ID,
      description: translate(
        'auto.components.sidebar.manualSortSwitch.description',
        'Manual keeps workspaces where you drop them.'
      ),
      duration: 8000,
      onDismiss: retire,
      onAutoClose: retire,
      action: previousLabel
        ? {
            label: translate(
              'auto.components.sidebar.manualSortSwitch.restore',
              'Back to {{label}}',
              {
                label: previousLabel
              }
            ),
            // The sortBy change retires the toast through the subscription above.
            onClick: () => {
              if (!retired) {
                setSortBy(previousSortBy)
              }
            }
          }
        : undefined
    }
  )
}

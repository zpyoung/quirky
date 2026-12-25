import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } from '../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../shared/workspace-view/workspace-row-filters'
import { ALL_WORKSPACE_VIEW_ID } from '../../../../shared/workspace-view/workspace-view-ui'
import { switchSortToManualAfterDrop } from './manual-sort-switch-toast'
import { resolveWindowWorkspaceViewFromState } from './workspace-views/workspace-view-window-resolution'
import { useWorkspaceViewWindowStore } from './workspace-views/workspace-view-window-store'

const { toastInfo, toastDismiss } = vi.hoisted(() => ({
  toastInfo: vi.fn(),
  toastDismiss: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { info: toastInfo, dismiss: toastDismiss } }))

const initialState = useAppStore.getInitialState()

type ToastOptions = {
  id?: string
  onDismiss?: () => void
  action?: { label: string; onClick: () => void }
}

function lastToastOptions(): ToastOptions {
  const options: unknown = toastInfo.mock.calls.at(-1)?.[1]
  expect(options).toBeTypeOf('object')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: asserted to be the options object passed to toast.info above.
  return options as ToastOptions
}

describe('switchSortToManualAfterDrop', () => {
  beforeEach(() => {
    useAppStore.setState(initialState, true)
    toastInfo.mockClear()
    toastDismiss.mockClear()
  })

  afterEach(() => {
    if (toastInfo.mock.calls.length > 0) {
      lastToastOptions().onDismiss?.()
    }
    useAppStore.setState(initialState, true)
    useWorkspaceViewWindowStore.setState({ activeViewId: ALL_WORKSPACE_VIEW_ID, drafts: {} })
  })

  it('switches to Manual and offers a way back to the previous sort', () => {
    useAppStore.setState({ sortBy: 'smart' })
    switchSortToManualAfterDrop()

    expect(useAppStore.getState().sortBy).toBe('manual')
    expect(toastInfo).toHaveBeenCalledTimes(1)
    const options = lastToastOptions()
    expect(options.action?.label).toBe('Back to Agent Activity')

    options.action?.onClick()
    expect(useAppStore.getState().sortBy).toBe('smart')
  })

  it('does nothing when Manual is already active', () => {
    useAppStore.setState({ sortBy: 'manual' })
    switchSortToManualAfterDrop()

    expect(toastInfo).not.toHaveBeenCalled()
  })

  it('retires the toast once the user picks another sort', () => {
    useAppStore.setState({ sortBy: 'recent' })
    switchSortToManualAfterDrop()
    const options = lastToastOptions()

    useAppStore.setState({ sortBy: 'name' })
    expect(toastDismiss).toHaveBeenCalledWith(options.id)

    // A round trip back to Manual must not let the stale action override it.
    useAppStore.setState({ sortBy: 'manual' })
    options.action?.onClick()
    expect(useAppStore.getState().sortBy).toBe('manual')
  })

  it('changes the sort of the saved view on show, and leaves the shared sort alone', () => {
    useAppStore.setState({
      sortBy: 'name',
      savedWorkspaceViews: [
        {
          id: 'view-1',
          name: 'Backend',
          starred: true,
          filters: NO_WORKSPACE_ROW_FILTERS,
          activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
          groupBy: 'workspace-status',
          sortBy: 'recent',
          createdAt: 0
        }
      ]
    })
    useWorkspaceViewWindowStore.setState({ activeViewId: 'view-1', drafts: {} })

    switchSortToManualAfterDrop()

    expect(resolveWindowWorkspaceViewFromState(useAppStore.getState())).toMatchObject({
      sortBy: 'manual',
      isChanged: true
    })
    expect(useAppStore.getState().sortBy).toBe('name')

    lastToastOptions().action?.onClick()
    expect(resolveWindowWorkspaceViewFromState(useAppStore.getState())).toMatchObject({
      sortBy: 'recent',
      isChanged: false
    })
  })
})

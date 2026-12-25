import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  type WorkspaceViewActivityFilters
} from '../../../src/shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../src/shared/workspace-view/workspace-row-filters'
import {
  SavedWorkspaceViewParam,
  normalizeSavedWorkspaceViews
} from '../../../src/shared/workspace-view/workspace-view-ui'
import { savedViewsAfterSave, viewAfterSave } from './workspace-view-saving'
import {
  INITIAL_MOBILE_VIEW,
  applyDesktopViewSettings,
  hasUnsavedViewEdits,
  switchMobileView
} from './workspace-view-settings'

const activityFilters: WorkspaceViewActivityFilters = {
  ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  hideCompletedReviewWorkspaces: true
}
const release = {
  id: 'v1',
  name: 'Release',
  starred: true,
  filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['release'] },
  activityFilters,
  groupBy: 'repo',
  sortBy: 'name',
  createdAt: 1
}
const phone = applyDesktopViewSettings(INITIAL_MOBILE_VIEW, { savedWorkspaceViews: [release] })
const create = { kind: 'new', id: 'view-new', name: ' Mine ', starred: true, createdAt: 5 } as const

describe('saving a view from the phone', () => {
  it('adds a view of what All shows that a strict host accepts, once however often it is sent', () => {
    const filtered = { ...phone, filters: { ...phone.filters, tags: ['backend'] } }
    const views = savedViewsAfterSave([release], filtered, create)!
    expect(views[0]).toEqual(release)
    expect(SavedWorkspaceViewParam.parse(views[1])).toMatchObject({
      id: 'view-new',
      name: 'Mine',
      filters: { tags: ['backend'] }
    })
    expect(savedViewsAfterSave(views, filtered, create)).toHaveLength(2)

    const after = viewAfterSave(filtered, filtered, views, create)
    expect(after.activeViewId).toBe('view-new')
    expect(after.filters.tags).toEqual(['backend'])
    expect(switchMobileView(after, 'all').filters.tags).toEqual([])
  })

  it("keeps the activity filters the phone can't show, moving only the window hide-sleeping mirrors", () => {
    const onView = switchMobileView(phone, 'v1')
    const hiding = { ...onView, filters: { ...onView.filters, hideSleepingWorkspaces: true } }
    const [view] = normalizeSavedWorkspaceViews(
      savedViewsAfterSave([release], hiding, { kind: 'changes' })
    )
    expect(view?.filters.hideSleepingWorkspaces).toBe(true)
    expect(view?.activityFilters).toEqual({ ...activityFilters, activityWindow: 'live-only' })
  })

  it('saves its own change over a newer desktop edit to the same view', () => {
    const edited = { ...switchMobileView(phone, 'v1'), sortBy: 'recent' as const }
    const onHost = { ...release, name: 'Release 3', groupBy: 'pr-status', later: 'field' }
    expect(savedViewsAfterSave([onHost], edited, { kind: 'changes' })).toEqual([
      expect.objectContaining({
        name: 'Release 3',
        groupBy: 'pr-status',
        sortBy: 'recent',
        later: 'field'
      })
    ])
  })

  it('keeps an edit made while the save was out as unsaved', () => {
    const sent = { ...switchMobileView(phone, 'v1'), sortBy: 'recent' as const }
    const views = savedViewsAfterSave([release], sent, { kind: 'changes' })!
    expect(hasUnsavedViewEdits(viewAfterSave(sent, sent, views, { kind: 'changes' }))).toBe(false)
    const later = viewAfterSave({ ...sent, groupBy: 'none' }, sent, views, { kind: 'changes' })
    expect(later).toMatchObject({ groupBy: 'none', sortBy: 'recent' })
    expect(hasUnsavedViewEdits(later)).toBe(true)
  })

  it('has nothing to save to on Attention or once the view is gone', () => {
    expect(savedViewsAfterSave([release], switchMobileView(phone, 'needs-you'), create)).toBeNull()
    const onView = switchMobileView(phone, 'v1')
    expect(savedViewsAfterSave([], onView, { kind: 'changes' })).toBeNull()
  })
})

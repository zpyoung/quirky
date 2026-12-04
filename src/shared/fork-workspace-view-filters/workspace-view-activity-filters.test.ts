import { describe, expect, it } from 'vitest'
import { NO_WORKSPACE_ROW_FILTERS } from '../workspace-view/workspace-row-filters'
import {
  countActiveWorkspaceViewActivityFilters,
  DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  isWorkspaceViewActivityFiltersActive,
  normalizeWorkspaceViewActivityFilters,
  omitSavedViewActivityFilters,
  preserveSavedViewActivityFilters,
  syncHideSleepingToActivityWindow,
  workspaceViewActivityFiltersDiffer,
  WorkspaceViewActivityFiltersParam,
  type WorkspaceViewActivityFilters
} from './workspace-view-activity-filters'

const DEFAULTS = DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS

function withFilters(patch: Partial<WorkspaceViewActivityFilters>): WorkspaceViewActivityFilters {
  return { ...DEFAULTS, ...patch }
}

describe('normalizeWorkspaceViewActivityFilters', () => {
  it('derives the window from the legacy hide-sleeping filter when the group is missing', () => {
    expect(normalizeWorkspaceViewActivityFilters(undefined, true)).toEqual({
      ...DEFAULTS,
      activityWindow: 'live-only'
    })
    expect(normalizeWorkspaceViewActivityFilters(undefined, false)).toEqual(DEFAULTS)
    expect(normalizeWorkspaceViewActivityFilters('nope', false)).toEqual(DEFAULTS)
    expect(normalizeWorkspaceViewActivityFilters([], false)).toEqual(DEFAULTS)
  })

  it('keeps a stored window over the legacy filter', () => {
    expect(
      normalizeWorkspaceViewActivityFilters({ ...DEFAULTS, activityWindow: 'week' }, true)
        .activityWindow
    ).toBe('week')
  })

  it('defaults a malformed window inside an existing group regardless of the legacy filter', () => {
    expect(
      normalizeWorkspaceViewActivityFilters({ activityWindow: 'invalid' }, true).activityWindow
    ).toBe('all')
    expect(normalizeWorkspaceViewActivityFilters({}, true).activityWindow).toBe('all')
  })

  it('falls back field by field when one value is malformed', () => {
    expect(
      normalizeWorkspaceViewActivityFilters(
        {
          activityWindow: 'fortnight',
          activityCustomDays: 0,
          hideCompletedReviewWorkspaces: true,
          hidePassingCheckWorkspaces: 'yes',
          hideArchivedWorkspaces: false
        },
        false
      )
    ).toEqual({
      activityWindow: 'all',
      activityCustomDays: DEFAULTS.activityCustomDays,
      hideCompletedReviewWorkspaces: true,
      hidePassingCheckWorkspaces: false,
      hideArchivedWorkspaces: false
    })
  })

  it('keeps a valid custom day count and rejects a fractional or negative one', () => {
    expect(
      normalizeWorkspaceViewActivityFilters({ activityCustomDays: 7 }, false).activityCustomDays
    ).toBe(7)
    expect(
      normalizeWorkspaceViewActivityFilters({ activityCustomDays: 1.5 }, false).activityCustomDays
    ).toBe(DEFAULTS.activityCustomDays)
    expect(
      normalizeWorkspaceViewActivityFilters({ activityCustomDays: -3 }, false).activityCustomDays
    ).toBe(DEFAULTS.activityCustomDays)
  })
})

describe('syncHideSleepingToActivityWindow', () => {
  it('turns hide-sleeping on for Live only and off for every other window', () => {
    const hidden = { ...NO_WORKSPACE_ROW_FILTERS, hideSleepingWorkspaces: true }
    expect(
      syncHideSleepingToActivityWindow(
        NO_WORKSPACE_ROW_FILTERS,
        withFilters({ activityWindow: 'live-only' })
      ).hideSleepingWorkspaces
    ).toBe(true)
    expect(
      syncHideSleepingToActivityWindow(hidden, withFilters({ activityWindow: 'week' }))
        .hideSleepingWorkspaces
    ).toBe(false)
    expect(syncHideSleepingToActivityWindow(hidden, DEFAULTS).hideSleepingWorkspaces).toBe(false)
  })

  it('leaves the other filters alone', () => {
    const filters = { ...NO_WORKSPACE_ROW_FILTERS, tags: ['urgent'], hideSleepingWorkspaces: true }
    expect(syncHideSleepingToActivityWindow(filters, DEFAULTS)).toEqual({
      ...filters,
      hideSleepingWorkspaces: false
    })
  })
})

describe('workspaceViewActivityFiltersDiffer', () => {
  it('is false for equal groups', () => {
    expect(workspaceViewActivityFiltersDiffer(DEFAULTS, { ...DEFAULTS })).toBe(false)
  })

  it.each([
    { activityWindow: 'today' as const },
    { hideCompletedReviewWorkspaces: true },
    { hidePassingCheckWorkspaces: true },
    { hideArchivedWorkspaces: false }
  ])('sees a change in %o', (patch) => {
    expect(workspaceViewActivityFiltersDiffer(DEFAULTS, withFilters(patch))).toBe(true)
  })

  it('compares custom days only when both sides are custom', () => {
    expect(
      workspaceViewActivityFiltersDiffer(
        withFilters({ activityWindow: 'week', activityCustomDays: 3 }),
        withFilters({ activityWindow: 'week', activityCustomDays: 90 })
      )
    ).toBe(false)
    expect(
      workspaceViewActivityFiltersDiffer(
        withFilters({ activityWindow: 'custom', activityCustomDays: 3 }),
        withFilters({ activityWindow: 'custom', activityCustomDays: 90 })
      )
    ).toBe(true)
  })
})

describe('isWorkspaceViewActivityFiltersActive', () => {
  it('is false for the defaults and for Live only alone', () => {
    expect(isWorkspaceViewActivityFiltersActive(DEFAULTS)).toBe(false)
    expect(isWorkspaceViewActivityFiltersActive(withFilters({ activityWindow: 'live-only' }))).toBe(
      false
    )
  })

  it('counts a time window, a review flag and showing archived', () => {
    expect(isWorkspaceViewActivityFiltersActive(withFilters({ activityWindow: 'month' }))).toBe(
      true
    )
    expect(
      isWorkspaceViewActivityFiltersActive(withFilters({ hidePassingCheckWorkspaces: true }))
    ).toBe(true)
    expect(
      isWorkspaceViewActivityFiltersActive(withFilters({ hideArchivedWorkspaces: false }))
    ).toBe(true)
  })

  it('counts Live only together with another active setting', () => {
    expect(
      isWorkspaceViewActivityFiltersActive(
        withFilters({ activityWindow: 'live-only', hideCompletedReviewWorkspaces: true })
      )
    ).toBe(true)
  })
})

describe('countActiveWorkspaceViewActivityFilters', () => {
  it('counts a time window and each review flag, but not Live only or archived', () => {
    expect(countActiveWorkspaceViewActivityFilters(DEFAULTS)).toBe(0)
    expect(
      countActiveWorkspaceViewActivityFilters(withFilters({ activityWindow: 'live-only' }))
    ).toBe(0)
    expect(
      countActiveWorkspaceViewActivityFilters(withFilters({ hideArchivedWorkspaces: false }))
    ).toBe(0)
    expect(countActiveWorkspaceViewActivityFilters(withFilters({ activityWindow: 'custom' }))).toBe(
      1
    )
    expect(
      countActiveWorkspaceViewActivityFilters(
        withFilters({
          activityWindow: 'today',
          hideCompletedReviewWorkspaces: true,
          hidePassingCheckWorkspaces: true
        })
      )
    ).toBe(3)
  })
})

describe('WorkspaceViewActivityFiltersParam', () => {
  it('accepts a full group and rejects a missing key, an unknown key and a bad value', () => {
    expect(WorkspaceViewActivityFiltersParam.safeParse(DEFAULTS).success).toBe(true)
    const { hideArchivedWorkspaces: _omitted, ...missing } = DEFAULTS
    expect(WorkspaceViewActivityFiltersParam.safeParse(missing).success).toBe(false)
    expect(WorkspaceViewActivityFiltersParam.safeParse({ ...DEFAULTS, extra: 1 }).success).toBe(
      false
    )
    expect(
      WorkspaceViewActivityFiltersParam.safeParse({ ...DEFAULTS, activityWindow: 'fortnight' })
        .success
    ).toBe(false)
    expect(
      WorkspaceViewActivityFiltersParam.safeParse({ ...DEFAULTS, activityCustomDays: 0 }).success
    ).toBe(false)
  })
})

describe('preserveSavedViewActivityFilters', () => {
  const stored = [
    { id: 'a', name: 'A', activityFilters: withFilters({ activityWindow: 'week' }) },
    { id: 'b', name: 'B' }
  ]

  it('copies the stored group onto an incoming view that omits the key', () => {
    expect(preserveSavedViewActivityFilters([{ id: 'a', name: 'Renamed' }], stored)).toEqual([
      { id: 'a', name: 'Renamed', activityFilters: withFilters({ activityWindow: 'week' }) }
    ])
  })

  it('keeps an incoming group, even a different one', () => {
    const incoming = [{ id: 'a', name: 'A', activityFilters: DEFAULTS }]
    expect(preserveSavedViewActivityFilters(incoming, stored)).toEqual(incoming)
  })

  it('leaves a view alone when no stored view has the id or the stored view has no group', () => {
    const incoming = [
      { id: 'new', name: 'New' },
      { id: 'b', name: 'B' }
    ]
    expect(preserveSavedViewActivityFilters(incoming, stored)).toEqual(incoming)
  })

  it('returns a non-array input unchanged and tolerates a non-array store', () => {
    expect(preserveSavedViewActivityFilters(undefined, stored)).toBeUndefined()
    expect(preserveSavedViewActivityFilters('x', stored)).toBe('x')
    const incoming = [{ id: 'a' }]
    expect(preserveSavedViewActivityFilters(incoming, undefined)).toEqual(incoming)
  })

  it('passes non-object entries through', () => {
    expect(preserveSavedViewActivityFilters(['junk', null], stored)).toEqual(['junk', null])
  })
})

describe('omitSavedViewActivityFilters', () => {
  it('drops the group from each view and keeps every other key', () => {
    const views = [{ id: 'a', name: 'A', activityFilters: DEFAULTS }, { id: 'b' }]
    expect(omitSavedViewActivityFilters(views)).toEqual([{ id: 'a', name: 'A' }, { id: 'b' }])
    expect(views[0]).toHaveProperty('activityFilters')
  })

  it('passes entries that are not objects through', () => {
    expect(omitSavedViewActivityFilters(['junk', null])).toEqual(['junk', null])
  })
})

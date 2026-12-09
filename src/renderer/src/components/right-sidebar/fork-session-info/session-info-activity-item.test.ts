import { describe, expect, it } from 'vitest'
import { getVisibleRightSidebarActivityItems } from '../right-sidebar-activity-visibility'
import { getSessionInfoActivityItem } from './session-info-activity-item'

describe('Session Info activity item', () => {
  it.each([
    { isFolder: false, isFolderWorkspace: false, hasRemoteHost: false },
    { isFolder: true, isFolderWorkspace: true, hasRemoteHost: false },
    { isFolder: false, isFolderWorkspace: false, hasRemoteHost: true }
  ])('stays visible for every workspace kind', (visibility) => {
    expect(
      getVisibleRightSidebarActivityItems([getSessionInfoActivityItem()], visibility)
    ).toHaveLength(1)
  })
})

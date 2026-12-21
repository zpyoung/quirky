// Main stores a tab's preview flag only while it is true, so the window
// writes no `isPreview: false` either; a save carrying one would change the tab in main's model.

import type { Tab } from '../../../../../shared/tab-types'

/** A new tab's preview flag. */
export function createdTabPreviewFlag(isPreview: boolean | undefined): Pick<Tab, 'isPreview'> {
  return isPreview ? { isPreview: true } : {}
}

/** The tab with its preview ended. */
export function withPreviewEnded(tab: Tab): Tab {
  const { isPreview: _ended, ...rest } = tab
  return rest
}

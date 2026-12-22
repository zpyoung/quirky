import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearMobileBrowserViewModeState,
  getInitialMobileBrowserViewMode,
  saveMobileBrowserViewMode
} from './mobile-browser-view-mode-state'

describe('mobile browser view mode state', () => {
  beforeEach(() => {
    clearMobileBrowserViewModeState()
  })

  it.each([
    ['worktree-1', 'page-1', undefined, 'web'],
    ['worktree-1', null, undefined, 'web'],
    ['folder:workspace-1', 'page-1', 'file:///Users/me/report%20one.HTML?generated=1', 'mobile'],
    ['worktree-1', 'page-2', 'file:///C:/Users/me/report.htm', 'mobile'],
    ['worktree-1', 'page-1', 'https://example.com/report.html', 'web'],
    ['worktree-1', 'page-2', 'file:///repo/notes.txt', 'web']
  ])('opens %s %s showing %s in %s view', (worktreeId, pageId, url, mode) => {
    expect(getInitialMobileBrowserViewMode(worktreeId, pageId, url)).toBe(mode)
  })

  it('restores the last mode for the same browser page after remount', () => {
    saveMobileBrowserViewMode('worktree-1', 'page-1', 'mobile')

    expect(getInitialMobileBrowserViewMode('worktree-1', 'page-1')).toBe('mobile')
    expect(getInitialMobileBrowserViewMode('worktree-1', 'page-2')).toBe('web')
    expect(getInitialMobileBrowserViewMode('worktree-2', 'page-1')).toBe('web')
  })

  it('preserves an explicit web choice for a local HTML report', () => {
    saveMobileBrowserViewMode('worktree-1', 'page-1', 'web')

    expect(
      getInitialMobileBrowserViewMode('worktree-1', 'page-1', 'file:///repo/report.html')
    ).toBe('web')
  })
})

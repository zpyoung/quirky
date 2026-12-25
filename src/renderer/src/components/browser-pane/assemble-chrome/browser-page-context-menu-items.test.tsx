// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserPageContextMenuState } from '../describe-page/browser-page-types'
import { BrowserPageContextMenuItems } from './browser-page-context-menu-items'

afterEach(cleanup)

const page: BrowserPageContextMenuState = {
  linkUrl: null,
  pageUrl: 'https://example.com/limits',
  selectionText: '',
  editable: null,
  image: null,
  x: 0,
  y: 0,
  pagePoint: { x: 0, y: 0 }
}

function openMenu(menu: Partial<BrowserPageContextMenuState>) {
  const run = vi.fn()
  render(
    <BrowserPageContextMenuItems
      menu={{ ...page, ...menu }}
      canGoBack={false}
      canGoForward={false}
      onClose={() => {}}
      actions={{
        edit: () => {},
        openInNewTab: () => {},
        openExternal: () => {},
        goBack: () => {},
        goForward: () => {},
        reload: () => {},
        captures: [{ label: 'Save to Library', run }]
      }}
    />
  )
  return run
}
const saveItem = () => screen.queryByText('Save to Library')

it.each(['', 'Use a token bucket.'])('saves the page with only the selected text: "%s"', (text) => {
  const run = openMenu({ selectionText: text })
  const item = saveItem()
  if (!item) {
    throw new Error('nothing to press')
  }
  fireEvent.click(item)
  expect(run.mock.calls).toEqual([[page.pageUrl, text]])
})

it.each([
  ['a page that is not on the web', { pageUrl: 'file:///Users/me/notes.html' }],
  [
    'text typed into a form',
    {
      selectionText: 'hunter2',
      editable: {
        canUndo: false,
        canRedo: false,
        canCut: true,
        canCopy: true,
        canPaste: true,
        canSelectAll: true,
        spelling: { misspelledWord: '', suggestions: [] }
      }
    }
  ]
])('never offers %s', (_, menu) => {
  openMenu(menu)
  expect(saveItem()).toBeNull()
})

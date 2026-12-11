// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { createRef } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ChatFindBar } from './ChatFindBar'
import type { ChatFind } from './use-chat-find'

afterEach(cleanup)

function stubFind(): ChatFind {
  return {
    isOpen: true,
    query: '',
    setQuery: () => {},
    close: () => {},
    open: undefined,
    onKeyDownCapture: () => {},
    rootRef: createRef<HTMLDivElement>(),
    barRef: createRef<HTMLDivElement>(),
    inputRef: createRef<HTMLInputElement>(),
    revealMatch: () => {}
  }
}

it('leaves its placement to the chat view, so it sizes against the transcript and not a zero-width slot', () => {
  render(<ChatFindBar find={stubFind()} isVisible />)
  const bar = screen.getByRole('search')
  // happy-dom draws no layout: a self-positioned bar inside the view's absolute slot took that
  // slot's zero width as its containing block and collapsed to a pill with a hidden input.
  expect(bar).not.toHaveClass('absolute')
  expect(bar).not.toHaveClass('fixed')
  expect(bar).toHaveClass('max-w-full')
  expect(screen.getByRole('textbox', { name: 'Find in chat' })).toHaveFocus()
})

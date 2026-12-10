// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BrowserFind from './BrowserFind'

function createWebviewRef(): {
  ref: React.RefObject<Electron.WebviewTag | null>
  findInPage: ReturnType<typeof vi.fn>
  stopFindInPage: ReturnType<typeof vi.fn>
  addEventListener: ReturnType<typeof vi.fn>
  removeEventListener: ReturnType<typeof vi.fn>
  found: (requestId: number, activeMatchOrdinal: number, matches: number) => void
} {
  let requestSequence = 0
  const findInPage = vi.fn(() => ++requestSequence)
  const stopFindInPage = vi.fn()
  // Track listeners independently of ref.current to verify cleanup after a guest swap.
  const events = new EventTarget()
  const addEventListener = vi.fn((type: string, listener: EventListener) =>
    events.addEventListener(type, listener)
  )
  const removeEventListener = vi.fn((type: string, listener: EventListener) =>
    events.removeEventListener(type, listener)
  )
  const found = (requestId: number, activeMatchOrdinal: number, matches: number): void => {
    events.dispatchEvent(
      Object.assign(new Event('found-in-page'), {
        result: { requestId, activeMatchOrdinal, matches, finalUpdate: true }
      })
    )
  }
  const ref = {
    current: {
      findInPage,
      stopFindInPage,
      addEventListener,
      removeEventListener
    } as unknown as Electron.WebviewTag
  }
  return { ref, findInPage, stopFindInPage, addEventListener, removeEventListener, found }
}

function openFindWithQuery(query: string): ReturnType<typeof createWebviewRef> {
  const webview = createWebviewRef()
  vi.useFakeTimers()
  render(<BrowserFind browserPageId="page-1" isOpen onClose={vi.fn()} webviewRef={webview.ref} />)
  fireEvent.change(screen.getByPlaceholderText('Find in page...'), { target: { value: query } })
  act(() => {
    vi.advanceTimersByTime(250)
  })
  return webview
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('BrowserFind session flags', () => {
  it('starts a new find session when the query changes', () => {
    const { findInPage } = openFindWithQuery('needle')

    expect(findInPage).toHaveBeenLastCalledWith('needle', { findNext: true })
  })

  it('advances forward as a follow-up request, not a new session', () => {
    const { findInPage } = openFindWithQuery('needle')
    findInPage.mockClear()

    fireEvent.click(screen.getByTitle('Next match'))

    expect(findInPage).toHaveBeenCalledExactlyOnceWith('needle', {
      forward: true,
      findNext: false
    })
  })

  it('advances backward as a follow-up request, not a new session', () => {
    const { findInPage } = openFindWithQuery('needle')
    findInPage.mockClear()

    fireEvent.click(screen.getByTitle('Previous match'))

    expect(findInPage).toHaveBeenCalledExactlyOnceWith('needle', {
      forward: false,
      findNext: false
    })
  })

  it('treats Enter and Shift+Enter as follow-up requests in both directions', () => {
    const { findInPage } = openFindWithQuery('needle')
    findInPage.mockClear()
    const input = screen.getByPlaceholderText('Find in page...')

    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })

    expect(findInPage.mock.calls).toEqual([
      ['needle', { forward: true, findNext: false }],
      ['needle', { forward: false, findNext: false }]
    ])
  })

  it('starts the new query when Enter is pressed before its debounce settles', () => {
    const webview = createWebviewRef()
    vi.useFakeTimers()
    render(<BrowserFind browserPageId="page-1" isOpen onClose={vi.fn()} webviewRef={webview.ref} />)
    const input = screen.getByPlaceholderText('Find in page...')

    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(webview.findInPage).toHaveBeenCalledExactlyOnceWith('needle', {
      forward: true,
      findNext: true
    })
    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(webview.findInPage).toHaveBeenCalledTimes(1)
  })
})

// Why this case exists now: a client-hosted pane used to be rebuilt when its page generation
// changed, which took the listener with it. It re-attaches a new guest under the same mount
// instead, so nothing but the generation tells the find bar its node is dead.
describe('BrowserFind listener rebinding', () => {
  it('moves the found-in-page listener onto a guest swapped in under the same mount', () => {
    const first = createWebviewRef()
    const { rerender } = render(
      <BrowserFind
        browserPageId="page-1"
        isOpen
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={1}
      />
    )
    const staleListener = first.addEventListener.mock.calls.find(
      (call) => call[0] === 'found-in-page'
    )?.[1]
    expect(staleListener).toBeTypeOf('function')

    const second = createWebviewRef()
    first.ref.current = second.ref.current
    rerender(
      <BrowserFind
        browserPageId="page-1"
        isOpen
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={2}
      />
    )

    expect(second.addEventListener).toHaveBeenCalledWith('found-in-page', expect.any(Function))
    // Why the old guest is asserted too: the pane no longer owns it, but the host may still hold it
    // alive across the restart, and a listener left behind counts matches into a dead bar forever.
    expect(first.removeEventListener).toHaveBeenCalledWith('found-in-page', staleListener)
  })
})

describe('BrowserFind result ownership', () => {
  it('searches a replacement guest and discards the previous guest counts', () => {
    vi.useFakeTimers()
    const first = createWebviewRef()
    const { rerender } = render(
      <BrowserFind
        browserPageId="page-1"
        isOpen
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={1}
      />
    )
    fireEvent.change(screen.getByPlaceholderText('Find in page...'), {
      target: { value: 'needle' }
    })
    act(() => vi.advanceTimersByTime(250))
    act(() => first.found(1, 2, 7))
    expect(screen.getByText('2 of 7')).not.toBeNull()

    const second = createWebviewRef()
    first.ref.current = second.ref.current
    rerender(
      <BrowserFind
        browserPageId="page-1"
        isOpen
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={2}
      />
    )

    expect(screen.getByPlaceholderText('Find in page...').getAttribute('value')).toBe('needle')
    expect(screen.queryByText('2 of 7')).toBeNull()
    expect(screen.queryByText('No matches')).toBeNull()
    act(() => vi.advanceTimersByTime(250))
    expect(second.findInPage).toHaveBeenCalledExactlyOnceWith('needle', { findNext: true })
    act(() => first.found(1, 6, 7))
    expect(screen.queryByText('6 of 7')).toBeNull()
    act(() => second.found(1, 1, 3))
    expect(screen.getByText('1 of 3')).not.toBeNull()
    fireEvent.click(screen.getByTitle('Next match'))
    expect(second.findInPage).toHaveBeenLastCalledWith('needle', { forward: true, findNext: false })
  })

  it('ignores replies from an older request in the same guest', () => {
    const webview = openFindWithQuery('needle')
    act(() => webview.found(1, 1, 2))
    expect(screen.getByText('1 of 2')).not.toBeNull()
    fireEvent.change(screen.getByPlaceholderText('Find in page...'), {
      target: { value: 'replacement' }
    })
    expect(screen.queryByText('1 of 2')).toBeNull()
    expect(screen.queryByText('No matches')).toBeNull()
    act(() => vi.advanceTimersByTime(250))
    act(() => webview.found(2, 1, 4))
    expect(screen.getByText('1 of 4')).not.toBeNull()
    act(() => webview.found(1, 2, 2))
    expect(screen.getByText('1 of 4')).not.toBeNull()
  })

  it('ignores a delayed reply after advancing the current query', () => {
    const webview = openFindWithQuery('needle')
    fireEvent.click(screen.getByTitle('Next match'))
    act(() => webview.found(2, 2, 7))
    expect(screen.getByText('2 of 7')).not.toBeNull()
    act(() => webview.found(1, 1, 7))
    expect(screen.getByText('2 of 7')).not.toBeNull()
  })

  it('does not search an empty query after replacing the guest', () => {
    vi.useFakeTimers()
    const first = createWebviewRef()
    const { rerender } = render(
      <BrowserFind
        browserPageId="page-1"
        isOpen
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={1}
      />
    )
    const second = createWebviewRef()
    first.ref.current = second.ref.current
    rerender(
      <BrowserFind
        browserPageId="page-1"
        isOpen
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={2}
      />
    )
    act(() => vi.advanceTimersByTime(250))
    expect(second.findInPage).not.toHaveBeenCalled()
  })

  it('waits to search a replacement guest until a closed Find bar reopens', () => {
    vi.useFakeTimers()
    const first = createWebviewRef()
    const { rerender } = render(
      <BrowserFind
        browserPageId="page-1"
        isOpen
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={1}
      />
    )
    fireEvent.change(screen.getByPlaceholderText('Find in page...'), {
      target: { value: 'needle' }
    })
    act(() => vi.advanceTimersByTime(250))
    act(() => first.found(1, 1, 2))
    rerender(
      <BrowserFind
        browserPageId="page-1"
        isOpen={false}
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={1}
      />
    )
    const second = createWebviewRef()
    first.ref.current = second.ref.current
    rerender(
      <BrowserFind
        browserPageId="page-1"
        isOpen={false}
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={2}
      />
    )
    act(() => vi.advanceTimersByTime(250))
    expect(second.findInPage).not.toHaveBeenCalled()
    rerender(
      <BrowserFind
        browserPageId="page-1"
        isOpen
        onClose={vi.fn()}
        webviewRef={first.ref}
        guestGeneration={2}
      />
    )
    expect(second.findInPage).toHaveBeenCalledExactlyOnceWith('needle', { findNext: true })
    expect(screen.queryByText('1 of 2')).toBeNull()
  })

  it('closes Find when Escape is forwarded from the matching guest only', () => {
    const previousApi: unknown = Reflect.get(window, 'api')
    let listener: ((args: { browserPageId: string }) => void) | null = null
    const unsubscribe = vi.fn()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        browser: {
          onGuestEscape: vi.fn((cb: (args: { browserPageId: string }) => void) => {
            listener = cb
            return unsubscribe
          })
        }
      }
    })
    try {
      const onClose = vi.fn()
      const webview = createWebviewRef()
      const { unmount } = render(
        <BrowserFind browserPageId="page-1" isOpen onClose={onClose} webviewRef={webview.ref} />
      )

      act(() => listener?.({ browserPageId: 'page-2' }))
      expect(onClose).not.toHaveBeenCalled()

      act(() => listener?.({ browserPageId: 'page-1' }))
      expect(onClose).toHaveBeenCalledTimes(1)

      unmount()
      expect(unsubscribe).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
    }
  })
})

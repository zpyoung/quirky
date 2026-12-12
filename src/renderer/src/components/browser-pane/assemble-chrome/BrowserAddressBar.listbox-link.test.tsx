// @vitest-environment happy-dom

import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserHistoryEntry } from '../../../../../shared/browser-workspace-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import BrowserAddressBar from './BrowserAddressBar'

const mocks = vi.hoisted(() => ({
  state: {
    browserUrlHistory: [] as BrowserHistoryEntry[],
    browserDefaultSearchEngine: null as string | null,
    browserKagiSessionLink: null as string | null,
    browserPagesByWorkspace: {
      'workspace-1': [{ id: 'page-1', worktreeId: 'wt-1', url: 'about:blank' }]
    }
  }
}))

vi.mock('@/components/tab-bar/open-tab-search-entries', () => ({
  selectOpenTabSearchBrowserPageState: () => ({
    browserPagesByWorkspace: mocks.state.browserPagesByWorkspace
  }),
  buildOpenTabSearchBrowserPages: () => []
}))
vi.mock('@/lib/browser-page-palette-activation', () => ({
  activateBrowserPagePaletteResult: vi.fn()
}))
vi.mock('../host-guest/browser-focus', () => ({ requestBrowserFocus: vi.fn() }))
vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
    { getState: () => mocks.state }
  )
}))

function typeInto(input: HTMLInputElement, value: string): void {
  // Why the prototype setter: React ignores a value change it did not see through its tracker.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.setSelectionRange(value.length, value.length)
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
}

function AddressBar({ label }: { label: string }): React.ReactElement {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  return (
    <div data-address-bar-instance={label}>
      <BrowserAddressBar
        pageId="page-1"
        value={value}
        onChange={setValue}
        onSubmit={vi.fn()}
        onNavigate={vi.fn()}
        inputRef={inputRef}
      />
    </div>
  )
}

describe('BrowserAddressBar suggestions listbox link', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()
    mocks.state.browserUrlHistory = [
      {
        url: 'http://localhost:3000/review-one',
        normalizedUrl: 'http://localhost:3000/review-one',
        title: 'Review one',
        lastVisitedAt: 1_700_000_000_000,
        visitCount: 4
      }
    ]
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
    vi.useRealTimers()
  })

  function addressInputs(): HTMLInputElement[] {
    return Array.from(
      container.querySelectorAll<HTMLInputElement>('input[data-quirky-browser-address-bar]')
    )
  }

  function controlledListbox(input: HTMLInputElement): HTMLElement | null {
    const id = input.getAttribute('aria-controls')
    return id ? document.getElementById(id) : null
  }

  it('points aria-controls at the mounted Suggestions listbox only while it is open', async () => {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <AddressBar label="solo" />
        </TooltipProvider>
      )
    })
    const [input] = addressInputs()
    expect(input.hasAttribute('aria-controls')).toBe(false)
    expect(input.getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      typeInto(input, 'review')
    })

    const listbox = controlledListbox(input)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(listbox?.getAttribute('role')).toBe('listbox')
    expect(listbox?.getAttribute('aria-label')).toBe('Suggestions')
    const options = Array.from(listbox?.querySelectorAll('[role="option"]') ?? [])
    expect(options.some((option) => option.textContent?.includes('Review one'))).toBe(true)
    expect(document.querySelectorAll(`[id="${listbox?.id}"]`)).toHaveLength(1)

    await act(async () => {
      input.focus()
      input.blur()
      vi.advanceTimersByTime(250)
    })

    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.hasAttribute('aria-controls')).toBe(false)
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  it('keeps each address bar linked to its own listbox when several are open', async () => {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <AddressBar label="first" />
          <AddressBar label="second" />
        </TooltipProvider>
      )
    })
    const inputs = addressInputs()
    expect(inputs).toHaveLength(2)

    await act(async () => {
      typeInto(inputs[0], 'review')
      typeInto(inputs[1], 'review')
    })

    const listboxes = inputs.map(controlledListbox)
    expect(listboxes.every((listbox) => listbox?.getAttribute('role') === 'listbox')).toBe(true)
    expect(listboxes[0]).not.toBe(listboxes[1])
    expect(new Set(inputs.map((input) => input.getAttribute('aria-controls'))).size).toBe(2)
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(2)
  })
})

// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { AvatarDownBanner } from './AvatarDownBanner'

vi.mock('../needs-you/NeedsYouList', () => ({ NeedsYouList: () => null }))

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

const originalState = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(originalState, true)
})

it('opens the local Avatar settings from an ineligible engine, clearing a previous settings search', () => {
  useAppStore.setState({
    activeView: 'terminal',
    settingsSearchQuery: 'unrelated setting',
    settingsNavigationTarget: {
      pane: 'general',
      repoId: null,
      hostScope: { kind: 'environment', environmentId: 'remote-host' }
    }
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    act(() => root.render(<AvatarDownBanner reason="no-eligible-engine" />))
    const button = container.querySelector('button')
    expect(button?.textContent).toBe('Open settings')
    if (!button) {
      throw new Error('Missing settings recovery button')
    }
    act(() => button.click())

    const state = useAppStore.getState()
    expect(state.activeView).toBe('settings')
    expect(state.settingsNavigationTarget).toEqual({
      pane: 'avatar',
      repoId: null,
      hostScope: { kind: 'local' }
    })
    expect(state.settingsSearchQuery).toBe('')
    expect(state.previousViewBeforeSettings).toBe('terminal')
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

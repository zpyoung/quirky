import { describe, expect, it } from 'vitest'
import { createSettingsSearchState, type SettingsSearchState } from './settings-search-state'

function createTestSearchState(): {
  getState: () => SettingsSearchState
  setState: (state: Partial<SettingsSearchState>) => void
} {
  let state = {} as SettingsSearchState
  const setState = (updates: Partial<SettingsSearchState>): void => {
    state = { ...state, ...updates }
  }
  state = createSettingsSearchState(setState)
  return { getState: () => state, setState }
}

describe('settings search state', () => {
  it('updates the sidebar search input without filtering the active pane', () => {
    const store = createTestSearchState()

    store.getState().setSettingsSearchQuery('terminal')

    expect(store.getState().settingsSearchInputQuery).toBe('terminal')
    expect(store.getState().settingsSearchQuery).toBe('')
  })

  it('clears both input and filter queries when reset to empty', () => {
    const store = createTestSearchState()
    store.setState({ settingsSearchInputQuery: 'terminal', settingsSearchQuery: 'terminal' })

    store.getState().setSettingsSearchQuery('')

    expect(store.getState().settingsSearchInputQuery).toBe('')
    expect(store.getState().settingsSearchQuery).toBe('')
  })
})

// @vitest-environment happy-dom
import { createContext, useContext, type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { NewChatEngineSetting } from './NewChatEngineSetting'

const state = vi.hoisted(() => ({
  settingsSearchQuery: '',
  localDetectedAgentIdsByContext: { host: ['claude', 'codex'] }
}))
vi.mock('../../store', () => ({
  useAppStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), {
    getState: () => state
  })
}))
vi.mock('../ui/select', () => {
  const SelectContext = createContext<(value: string) => void>(() => {})
  return {
    Select: ({
      value,
      onValueChange,
      children
    }: {
      value: string
      onValueChange: (value: string) => void
      children: ReactNode
    }) => (
      <SelectContext.Provider value={onValueChange}>
        <div data-slot="select" data-value={value}>
          {children}
        </div>
      </SelectContext.Provider>
    ),
    SelectTrigger: ({ children, ...props }: { children: ReactNode; 'aria-label'?: string }) => (
      <span {...props}>{children}</span>
    ),
    SelectValue: () => null,
    SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    SelectItem: ({ value, children }: { value: string; children: ReactNode }) => {
      const onValueChange = useContext(SelectContext)
      return (
        <button type="button" onClick={() => onValueChange(value)}>
          {children}
        </button>
      )
    }
  }
})

afterEach(cleanup)

function renderSetting(overrides: Partial<GlobalSettings> = {}) {
  const updateSettings = vi.fn()
  render(
    <NewChatEngineSetting
      settings={{ ...getDefaultSettings('/tmp'), ...overrides }}
      updateSettings={updateSettings}
    />
  )
  return updateSettings
}

function selects(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-slot="select"]'))
}

describe('NewChatEngineSetting', () => {
  it('starts on Automatic and offers no model until an engine is chosen', () => {
    renderSetting()
    expect(screen.getByText('New chats start on')).toBeTruthy()
    expect(selects()).toHaveLength(1)
    expect(selects()[0].dataset.value).toBe('__automatic-engine__')
  })

  it('lists the installed engines and writes the chosen one without a model', () => {
    const updateSettings = renderSetting({
      newChatEngine: { agent: 'claude', model: 'claude-opus' }
    })
    fireEvent.click(within(selects()[0]).getByRole('button', { name: 'Codex' }))
    expect(updateSettings).toHaveBeenCalledWith({ newChatEngine: { agent: 'codex' } })
  })

  it('clears the saved engine when Automatic is picked', () => {
    const updateSettings = renderSetting({ newChatEngine: { agent: 'claude' } })
    fireEvent.click(within(selects()[0]).getByRole('button', { name: 'Automatic' }))
    expect(updateSettings).toHaveBeenCalledWith({ newChatEngine: undefined })
  })

  it('keeps the saved model in the list and writes a model pick on the same engine', () => {
    const updateSettings = renderSetting({
      newChatEngine: { agent: 'codex', model: 'saved-model' }
    })
    expect(selects()).toHaveLength(2)
    expect(selects()[1].dataset.value).toBe('saved-model')
    fireEvent.click(within(selects()[1]).getByRole('button', { name: 'Default model' }))
    expect(updateSettings).toHaveBeenCalledWith({ newChatEngine: { agent: 'codex' } })
  })
})

// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PickerRoute } from './picker-route'
import { RouteShortcuts } from './RouteShortcuts'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  loadPickerRouteShortcuts,
  rememberPickerRoute,
  savePickerRouteShortcuts
} from './route-shortcuts-storage'

const labels = new Map<string, string>([
  ['omp', 'OMP'],
  ['pi-bolt', 'pi-bolt']
])

const ompRoute: PickerRoute = { agent: 'omp', model: 'openrouter/openai/gpt-5.5', effort: 'medium' }
const piRoute: PickerRoute = { agent: 'pi-bolt', model: 'anthropic/claude-opus-4-8' }

function renderShortcuts(draft: PickerRoute | null, onRecall = vi.fn()) {
  render(
    <TooltipProvider>
      <RouteShortcuts host="host-a" draft={draft} onRecall={onRecall} labels={labels} />
    </TooltipProvider>
  )
  return { onRecall }
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('RouteShortcuts', () => {
  it('recalls the last-used route per engine with its exact route as the label', () => {
    rememberPickerRoute('host-a', ompRoute)
    rememberPickerRoute('host-a', piRoute)
    const { onRecall } = renderShortcuts(null)

    const ompButton = screen.getByRole('button', {
      name: 'Last used: OMP · openrouter/openai/gpt-5.5 · medium'
    })
    fireEvent.click(ompButton)
    expect(onRecall).toHaveBeenCalledWith(ompRoute)
  })

  it('saves the draft as a named preset and removes only that preset', () => {
    renderShortcuts(ompRoute)

    fireEvent.click(screen.getByRole('button', { name: /Save preset/ }))
    fireEvent.change(screen.getByLabelText('Preset name'), { target: { value: 'Router' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('button', { name: /Recall preset Router/ })).toBeTruthy()
    expect(loadPickerRouteShortcuts('host-a').presets).toEqual([
      { name: 'Router', route: ompRoute }
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Remove preset Router' }))
    expect(screen.queryByRole('button', { name: /Recall preset Router/ })).toBeNull()
    expect(loadPickerRouteShortcuts('host-a').presets).toEqual([])
  })

  it('rejects a duplicate preset name without overwriting the saved preset', () => {
    savePickerRouteShortcuts('host-a', {
      lastUsed: [],
      presets: [{ name: 'Router', route: piRoute }]
    })
    renderShortcuts(ompRoute)

    fireEvent.click(screen.getByRole('button', { name: /Save preset/ }))
    fireEvent.change(screen.getByLabelText('Preset name'), { target: { value: 'router' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(screen.getByRole('alert')).toHaveTextContent(/already exists/)
    expect(loadPickerRouteShortcuts('host-a').presets).toEqual([{ name: 'Router', route: piRoute }])
  })

  it('recalls a preset whose engine is missing from labels instead of discarding it', () => {
    const missingRoute: PickerRoute = {
      agent: 'gone-engine',
      model: 'gone-provider/gone-model',
      effort: 'low'
    }
    savePickerRouteShortcuts('host-a', {
      lastUsed: [],
      presets: [{ name: 'Legacy', route: missingRoute }]
    })
    const { onRecall } = renderShortcuts(null)

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Recall preset Legacy: gone-engine · gone-provider/gone-model · low'
      })
    )
    expect(onRecall).toHaveBeenCalledWith(missingRoute)
  })
})

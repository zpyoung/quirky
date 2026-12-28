// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  loadPickerRouteShortcuts,
  rememberPickerRoute,
  savePickerRouteShortcuts
} from './route-shortcuts-storage'

const ompRoute = { agent: 'omp', model: 'openai/gpt-5.5', effort: 'high' }
const piRoute = { agent: 'pi-bolt', model: 'anthropic/claude-opus-4' }

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('rememberPickerRoute', () => {
  it('keeps one route per engine, keyed by execution host', () => {
    rememberPickerRoute('host-a', ompRoute)
    rememberPickerRoute('host-a', piRoute)
    rememberPickerRoute('host-a', { agent: 'omp', model: 'openrouter/gpt-5.5', effort: 'low' })
    rememberPickerRoute('host-b', ompRoute)

    expect(loadPickerRouteShortcuts('host-a').lastUsed).toEqual([
      piRoute,
      { agent: 'omp', model: 'openrouter/gpt-5.5', effort: 'low' }
    ])
    expect(loadPickerRouteShortcuts('host-b').lastUsed).toEqual([ompRoute])
  })

  it('reports quota failures without replacing the previous route', () => {
    rememberPickerRoute('host-a', piRoute)
    vi.spyOn(window.localStorage, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })
    expect(savePickerRouteShortcuts('host-a', { lastUsed: [ompRoute], presets: [] })).toBe(false)
    expect(loadPickerRouteShortcuts('host-a').lastUsed).toEqual([piRoute])
  })
})

describe('loadPickerRouteShortcuts', () => {
  it('keeps routes no longer offered and drops only invalid entries', () => {
    window.localStorage.setItem(
      'quirky.chat.pickerRoutes.v1:host-a',
      JSON.stringify({
        version: 1,
        lastUsed: [ompRoute, { agent: 'omp' }, 'junk'],
        presets: [
          { name: 'Gone', route: { agent: 'gone', model: 'gone-provider/gone-model' } },
          { name: 'Broken', route: { model: 'x' } }
        ]
      })
    )

    const loaded = loadPickerRouteShortcuts('host-a')
    expect(loaded.lastUsed).toEqual([ompRoute])
    expect(loaded.presets).toEqual([
      { name: 'Gone', route: { agent: 'gone', model: 'gone-provider/gone-model' } }
    ])
  })

  it('returns empty shortcuts for corrupt stored data', () => {
    window.localStorage.setItem('quirky.chat.pickerRoutes.v1:host-a', '{not json')

    expect(loadPickerRouteShortcuts('host-a')).toEqual({ lastUsed: [], presets: [] })
  })
})

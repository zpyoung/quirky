// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import {
  getAutomationRunNeighbors,
  getAutomationRunStartedAt,
  getAutomationRunStepKey
} from './automation-run-neighbors'

const NO_MODIFIERS = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }

describe('automation run stepping', () => {
  it('finds the newer and older neighbor in a newest-first history', () => {
    const runs = [{ id: 'c' }, { id: 'b' }, { id: 'a' }]
    expect(getAutomationRunNeighbors(runs, 'b')).toEqual({ newer: { id: 'c' }, older: { id: 'a' } })
    expect(getAutomationRunNeighbors(runs, 'c').newer).toBeNull()
    expect(getAutomationRunNeighbors(runs, 'missing')).toEqual({ newer: null, older: null })
  })

  it('maps K and J but not while typing or with modifiers', () => {
    expect(getAutomationRunStepKey({ key: 'k', ...NO_MODIFIERS })).toBe('newer')
    expect(getAutomationRunStepKey({ key: 'j', ...NO_MODIFIERS })).toBe('older')
    expect(getAutomationRunStepKey({ key: 'j', ...NO_MODIFIERS, metaKey: true })).toBeNull()
    expect(
      getAutomationRunStepKey({
        key: 'j',
        ...NO_MODIFIERS,
        target: document.createElement('input')
      })
    ).toBeNull()
  })

  it('reports no start for a skipped run', () => {
    expect(getAutomationRunStartedAt({ status: 'skipped_precheck', dispatchedAt: 5 })).toBeNull()
    expect(getAutomationRunStartedAt({ status: 'dispatch_failed', dispatchedAt: 5 })).toBe(5)
  })
})

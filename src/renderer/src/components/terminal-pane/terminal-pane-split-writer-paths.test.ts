import { beforeEach, describe, expect, it, vi } from 'vitest'
import { recordRuntimeCreatedTerminalPaneSplit } from './terminal-pane-lifecycle-primitives'

const mocks = vi.hoisted(() => ({
  recordFeatureInteraction: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      activeContextualTourId: null,
      recordFeatureInteraction: mocks.recordFeatureInteraction
    })
  }
}))

describe('terminal split writer paths', () => {
  beforeEach(() => {
    mocks.recordFeatureInteraction.mockReset()
  })

  it('records runtime split completion after SPLIT_TERMINAL_PANE_EVENT creates a pane', () => {
    expect(
      recordRuntimeCreatedTerminalPaneSplit(
        { id: 2 },
        {
          source: 'command',
          direction: 'vertical'
        }
      )
    ).toBe(true)

    expect(mocks.recordFeatureInteraction).toHaveBeenCalledWith('terminal-pane-split')
  })
})

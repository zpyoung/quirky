import { afterEach, describe, expect, it } from 'vitest'
import {
  isTerminalModelQueryAuthorityEnabled,
  shouldModelAnswerHiddenPtyQueries
} from './terminal-model-query-authority'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../ipc/pty-hidden-delivery-gate'

const ALL_ON = {
  terminalMainSideEffectAuthority: true,
  terminalHiddenDeliveryGate: true,
  terminalModelQueryAuthority: true
}

afterEach(() => {
  _resetHiddenRendererPtyDeliveryGateForTest()
})

describe('isTerminalModelQueryAuthorityEnabled', () => {
  it('defaults on, including for absent settings', () => {
    expect(isTerminalModelQueryAuthorityEnabled(ALL_ON)).toBe(true)
    expect(isTerminalModelQueryAuthorityEnabled({})).toBe(true)
    expect(isTerminalModelQueryAuthorityEnabled(null)).toBe(true)
    expect(isTerminalModelQueryAuthorityEnabled(undefined)).toBe(true)
  })
})

describe('shouldModelAnswerHiddenPtyQueries', () => {
  const answer = (ptyId: string, overrides: Record<string, boolean> = {}): boolean =>
    shouldModelAnswerHiddenPtyQueries({
      ptyId,
      settings: { ...ALL_ON, ...overrides },
      hasRemoteViewSubscriber: false
    })

  it('answers only for hidden-marked PTYs (the delivery decision is the reply decision)', () => {
    expect(answer('pty-1')).toBe(false)
    markHiddenRendererPty('pty-1')
    expect(answer('pty-1')).toBe(true)
    expect(answer('pty-other')).toBe(false)
  })
})

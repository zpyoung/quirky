import { describe, expect, it } from 'vitest'
import { MERCURY_TOOLS_CAPABILITY } from '../../shared/mercury-tools'
import { mercuryToolsCapabilities } from './mercury-tools-capability'
import {
  bindMercuryAvatarTools,
  bindMercuryBotTools,
  bindMercuryProposalHolds
} from './mercury-tool-host'

const gate = { invoke: async () => ({ result: null }) }
const bots = {
  get: () => null,
  update: async () => null,
  offerInstructions: async () => false,
  name: () => 'Scout'
}

describe('mercury-tools.v1', () => {
  it('is advertised only once this process binds the bots runtime, the holds and a gate', () => {
    // a headless host loads the tool host but binds none of them
    expect(mercuryToolsCapabilities()).toEqual([])
    bindMercuryAvatarTools(gate)
    expect(mercuryToolsCapabilities()).toEqual([])
    bindMercuryProposalHolds(
      async () => 'declined',
      () => null,
      () => {}
    )
    expect(mercuryToolsCapabilities()).toEqual([])
    bindMercuryBotTools(gate, bots)
    expect(mercuryToolsCapabilities()).toEqual([MERCURY_TOOLS_CAPABILITY])
  })
})

import { describe, expect, it } from 'vitest'
import { negotiateMercuryRuntime } from './mercury-runtime-capabilities'

const LEGACY = [
  'session-authority-v1',
  'rust-engine-subset-v1',
  'event-replay-v1',
  'session-recovery-v1',
  'execution-policy-v1'
]
const MCP = { contract: 'mcp-session-binding-v1', versions: [1], headers: ['Quirky-Session-Id'] }
const BUDGET = { contract: 'quirky-spend-grant-v1', mode: 'off', supported_versions: [1] }

describe('negotiateMercuryRuntime', () => {
  it('offers a legacy owner only what it advertised, with no binding or budget', () => {
    expect(negotiateMercuryRuntime({ capabilities: LEGACY })).toEqual({
      capabilities: LEGACY,
      mcpSessionBinding: null,
      spendBudget: null,
      ignored: []
    })
  })

  it('leaves out a capability whose description contradicts it, and any unknown name', () => {
    const features = negotiateMercuryRuntime({
      capabilities: [
        ...LEGACY,
        'mcp-session-binding-v1',
        'quirky-spend-grant-v1',
        'memory-notes-v1',
        'reliquary-memory-v1'
      ],
      mcp_session_binding: { ...MCP, versions: [2] },
      budget: { ...BUDGET, mode: 'soft' }
    })
    expect(features.capabilities).toEqual([...LEGACY, 'memory-notes-v1'])
    expect(features.mcpSessionBinding).toBeNull()
    expect(features.spendBudget).toBeNull()
    expect(features.ignored).toEqual([
      'mcp-session-binding-v1',
      'quirky-spend-grant-v1',
      'reliquary-memory-v1'
    ])
  })

  it('never takes a description member the owner did not advertise', () => {
    const features = negotiateMercuryRuntime({
      capabilities: LEGACY,
      mcp_session_binding: MCP,
      budget: { ...BUDGET, mode: 'hard' }
    })
    expect(features.mcpSessionBinding).toBeNull()
    expect(features.spendBudget).toBeNull()
    expect(features.capabilities).toEqual(LEGACY)
  })
})

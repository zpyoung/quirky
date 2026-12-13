import { describe, expect, it } from 'vitest'
import { negotiateMercuryRuntime } from '../mercury/mercury-runtime-capabilities'
import { mercuryOwnerBindsToolSessions } from './mercury-tool-binder'

// the order and case mcp-session-binding-v1 owners list them in runtime.describe
const HEADERS = [
  'Mercury-Session',
  'Mercury-Policy-Digest',
  'Mercury-Session-Capability',
  'Mercury-Turn',
  'Mercury-Call',
  'Mercury-Call-Origin'
]
const BINDING = { contract: 'mcp-session-binding-v1', versions: [1], headers: HEADERS }

const binds = (description: Record<string, unknown>) =>
  mercuryOwnerBindsToolSessions(negotiateMercuryRuntime(description))

describe('mercuryOwnerBindsToolSessions', () => {
  it('holds only for a negotiated binding that sends every header the bridge checks', () => {
    const advertised = ['execution-policy-v1', 'mcp-session-binding-v1']
    expect(binds({ capabilities: advertised, mcp_session_binding: BINDING })).toBe(true)
    // advertised, but without the description member negotiation requires
    expect(binds({ capabilities: advertised })).toBe(false)
    expect(
      binds({
        capabilities: advertised,
        mcp_session_binding: { ...BINDING, headers: HEADERS.slice(0, -1) }
      })
    ).toBe(false)
    // described, but never advertised
    expect(binds({ capabilities: ['execution-policy-v1'], mcp_session_binding: BINDING })).toBe(
      false
    )
  })
})

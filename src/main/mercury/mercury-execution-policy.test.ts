import { describe, expect, it } from 'vitest'
// copied unchanged from the fork's crates/gateway/tests/fixtures at 3ad0896971c3, the build Quirky pins
import conformance from './__fixtures__/execution-policy-v1.json'
import {
  canonicalMercuryJson,
  mercuryDigest,
  mercuryMcpToolDefinition,
  mercuryPolicyBound,
  mercuryPolicyDocument,
  mercuryToolSchemaDigest,
  readMercuryPolicyReport,
  type MercuryToolGrant
} from './mercury-execution-policy'

describe('execution-policy-v1 conformance', () => {
  it.each(conformance.policies)('normalizes, canonicalizes and digests $name', (vector) => {
    const tools: MercuryToolGrant[] = vector.input.tools.map((tool) => ({
      name: tool.name,
      source:
        tool.source === 'mcp:profile'
          ? 'mcp:profile'
          : tool.source === 'memory'
            ? 'memory'
            : 'builtin',
      ...('schema_digest' in tool ? { schemaDigest: tool.schema_digest } : {}),
      ...('required' in tool ? { required: tool.required } : {})
    }))
    const document = mercuryPolicyDocument(
      {
        policyId: vector.input.policy_id,
        revision: vector.input.revision,
        actor: vector.input.actor,
        role: vector.input.role,
        tools
      },
      {
        profileId: vector.input.profile,
        sessionId: vector.input.session,
        authorityEpoch: vector.input.gateway_generation
      }
    )
    expect(document).toEqual(vector.normalized)
    expect(canonicalMercuryJson(document)).toBe(vector.canonical)
    expect(mercuryDigest(document)).toBe(vector.digest)
  })

  it.each(conformance.tools)('pins the offered definition of $name', (vector) => {
    const definition = mercuryMcpToolDefinition(vector.prefix, vector.mcp_tool)
    expect({ type: 'function', function: definition }).toEqual(vector.definition)
    expect(canonicalMercuryJson({ type: 'function', function: definition })).toBe(vector.canonical)
    expect(mercuryToolSchemaDigest(definition)).toBe(vector.digest)
  })
})

describe('policy documents', () => {
  const binding = { profileId: 'p', sessionId: 's', authorityEpoch: 3 }
  const grant = { policyId: 'quirky-avatar', revision: 1, actor: 'quirky-host', role: 'avatar' }

  it('refuses an MCP grant without a pinned schema, as required mode does', () => {
    expect(() =>
      mercuryPolicyDocument(
        { ...grant, tools: [{ name: 'mcp__x', source: 'mcp:profile' }] },
        binding
      )
    ).toThrow(/schema digest/)
  })

  it('refuses a duplicate grant and a malformed digest', () => {
    const tool = { name: 'read_file', source: 'builtin' } as const
    expect(() => mercuryPolicyDocument({ ...grant, tools: [tool, tool] }, binding)).toThrow(/twice/)
    expect(() =>
      mercuryPolicyDocument(
        { ...grant, tools: [{ name: 'mcp__x', source: 'mcp:profile', schemaDigest: 'sha256:zz' }] },
        binding
      )
    ).toThrow(/sha256/)
  })

  it('counts a bind as proven only for the exact document, active, at this generation', () => {
    const document = mercuryPolicyDocument({ ...grant, tools: [] }, binding)
    const report = {
      extension: 'execution-policy-v1',
      state: 'active',
      reason: null,
      revision: 1,
      profile: 'p',
      session: 's',
      gateway_generation: 3,
      policy_digest: mercuryDigest(document)
    }
    expect(mercuryPolicyBound(report, document)).toBe(true)
    expect(mercuryPolicyBound({ ...report, state: 'invalidated' }, document)).toBe(false)
    expect(mercuryPolicyBound({ ...report, gateway_generation: 2 }, document)).toBe(false)
    expect(mercuryPolicyBound({ ...report, policy_digest: 'sha256:0' }, document)).toBe(false)
    expect(mercuryPolicyBound({ ...report, session: 'other' }, document)).toBe(false)
  })

  it('reads a malformed report as unavailable, never active', () => {
    expect(readMercuryPolicyReport({ state: 'active' }).state).toBe('unavailable')
    expect(readMercuryPolicyReport('active').state).toBe('unavailable')
    expect(
      readMercuryPolicyReport({
        extension: 'execution-policy-v1',
        state: 'unavailable',
        reason: 'required_tool_unavailable',
        missing: [{ name: 'mcp__propose', source: 'mcp:profile', required: true }]
      })
    ).toMatchObject({ reason: 'required_tool_unavailable', missing: ['mcp__propose'] })
  })
})

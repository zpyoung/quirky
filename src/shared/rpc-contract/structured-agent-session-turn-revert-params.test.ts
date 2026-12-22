import { describe, expect, it } from 'vitest'
import { AgentSessionTurnRevertParams } from './structured-agent-session-turn-revert-params'

const PARAMS = {
  envelope: {
    sessionId: '11111111-1111-4111-8111-111111111111',
    clientOperationId: 'operation-1',
    expectedRuntimeFence: 1,
    payloadFingerprint: 'a'.repeat(64)
  },
  turnId: 'turn-1',
  targets: [{ kind: 'delete-created', path: 'a.ts' }]
}

const accepts = (params: unknown): boolean => AgentSessionTurnRevertParams.safeParse(params).success

const targets = (count: number): unknown[] =>
  Array.from({ length: count }, (_, index) => ({ kind: 'restore-path', path: `${index}.ts` }))

describe('agentSession.turnRevert params', () => {
  it('accepts a request', () => {
    expect(AgentSessionTurnRevertParams.parse(PARAMS)).toEqual(PARAMS)
  })

  it('takes at most 200 targets and at least one', () => {
    expect(accepts({ ...PARAMS, targets: targets(200) })).toBe(true)
    expect(accepts({ ...PARAMS, targets: targets(201) })).toBe(false)
    expect(accepts({ ...PARAMS, targets: [] })).toBe(false)
  })

  it('applies the per-target limits', () => {
    const hunks = (count: number) => [
      { kind: 'hunks', path: 'a.ts', hunkIds: Array.from({ length: count }, () => 'a'.repeat(16)) }
    ]
    expect(accepts({ ...PARAMS, targets: hunks(500) })).toBe(true)
    expect(accepts({ ...PARAMS, targets: hunks(501) })).toBe(false)
    expect(
      accepts({ ...PARAMS, targets: [{ kind: 'delete-created', path: 'a'.repeat(4097) }] })
    ).toBe(false)
  })

  it('requires the mutation envelope', () => {
    const { envelope: _envelope, ...withoutEnvelope } = PARAMS
    expect(accepts(withoutEnvelope)).toBe(false)
    expect(accepts({ ...PARAMS, envelope: { ...PARAMS.envelope, payloadFingerprint: 'no' } })).toBe(
      false
    )
  })

  it('refuses keys it does not declare and a blank turn id', () => {
    expect(accepts({ ...PARAMS, force: true })).toBe(false)
    expect(accepts({ ...PARAMS, turnId: '' })).toBe(false)
  })
})

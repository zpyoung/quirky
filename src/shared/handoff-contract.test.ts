import { describe, expect, it } from 'vitest'
import {
  assessHandoffOperation,
  createHandoff,
  resolveHandoffPolicy
} from '../packages/plugin-sdk/handoff'
import {
  HANDOFF_FIXTURES,
  HANDOFF_INTERRUPTED_WRITE,
  HANDOFF_POLICY_FIXTURES
} from '../packages/plugin-sdk/handoff-fixtures'

const READY_CLEAN = resolveHandoffPolicy({
  requested: 'clean',
  session: 'lost',
  host: {
    freshSession: true,
    continueSession: false,
    workspace: 'shared',
    memory: 'unverified'
  }
})

describe('handoff policy', () => {
  it.each(HANDOFF_POLICY_FIXTURES)('$name', ({ request, expected }) => {
    const resolution = resolveHandoffPolicy(request)
    const outcome =
      resolution.status === 'ready'
        ? {
            status: resolution.status,
            effective: resolution.effective,
            reason: resolution.reason,
            gaps: resolution.isolation.gaps
          }
        : { status: resolution.status, reason: resolution.reason }
    expect(outcome).toEqual(expected)
    if (resolution.status === 'ready') {
      expect(resolution.requested).toBe(request.requested)
    }
  })
})

describe('handoff manifest', () => {
  it.each(HANDOFF_FIXTURES)('$name', ({ policy, request, expected }) => {
    const handoff = createHandoff({ ...request, resolution: resolveHandoffPolicy(policy) })
    if (expected.status === 'paused' || handoff.status === 'paused') {
      expect(handoff).toMatchObject(expected)
      return
    }
    const { manifest, text } = handoff
    expect(manifest.inputs.map(({ id }) => id).sort()).toEqual([...expected.passed].sort())
    expect(
      Object.fromEntries(manifest.audit.withheld.map(({ id, reason }) => [id, reason]))
    ).toEqual(expected.withheld)
    for (const { id, held } of request.items) {
      if (held.text !== null) {
        expect(text.includes(held.text), id).toBe(expected.passed.includes(id))
      }
    }
    expect(JSON.stringify(manifest)).not.toContain('MARKER')
    expect(manifest.authority).toEqual(request.authority)
    expect(manifest.allowance).toEqual(request.allowance)
  })

  it('shows an interrupted write to the replacement and refuses to issue it again', () => {
    const { request, expected } = HANDOFF_INTERRUPTED_WRITE
    const handoff = createHandoff({ ...request, resolution: READY_CLEAN })
    if (handoff.status !== 'ready') {
      throw new Error(handoff.reason)
    }
    expect(handoff.text).toContain('MARKER-UNRESOLVED')
    expect(handoff.text).toContain('MARKER-APPLIED')
    for (const [operation, reason] of Object.entries(expected)) {
      expect(assessHandoffOperation(handoff.manifest, operation), operation).toEqual({
        allowed: reason === null,
        reason
      })
    }
  })
})

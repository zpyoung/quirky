import { describe, expect, it } from 'vitest'
import { floorLiftingRule } from './avatar-rules'
import { actionRuleSpecSchema, avatarRuleSchema } from './avatar-schema'

const CONTEXT = { workstreamId: null, repoId: null, projectId: null }

function persistedRule(action: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    id: 'arule_1',
    text: 'a rule',
    kind: 'action',
    action,
    scope: { kind: 'global', id: null },
    coversKinds: null,
    state: 'active',
    createdBy: 'user',
    createdAt: 1,
    confirmedAt: 1,
    removedAt: null,
    ...extra
  }
}

describe('avatarRuleSchema', () => {
  it('degrades an effect this build does not know to addIrreversible', () => {
    const parsed = avatarRuleSchema.parse(
      persistedRule({ verb: 'worktree.rm', effect: 'someFutureEffect' })
    )
    expect(parsed.action?.effect).toBe('addIrreversible')
  })

  it('reads allowFloor with its pattern and condition', () => {
    const parsed = avatarRuleSchema.parse(
      persistedRule({
        verb: 'approval.respond',
        effect: 'allowFloor',
        pattern: {
          kind: 'command',
          value: 'pnpm test',
          scriptDigest: 'abc',
          scriptSource: 'vitest'
        }
      })
    )
    expect(parsed.action).toEqual({
      verb: 'approval.respond',
      effect: 'allowFloor',
      pattern: { kind: 'command', value: 'pnpm test', scriptDigest: 'abc', scriptSource: 'vitest' }
    })
    const removal = avatarRuleSchema.parse(
      persistedRule({ verb: 'worktree.rm', effect: 'allowFloor', condition: 'merged' })
    )
    expect(removal.action?.condition).toBe('merged')
  })

  it('parses a rule written before pattern and condition existed unchanged', () => {
    expect(actionRuleSpecSchema.parse({ verb: 'loops:resume', effect: 'allow' })).toEqual({
      verb: 'loops:resume',
      effect: 'allow'
    })
  })

  it('never lets a rule with an unknown condition lift the floor', () => {
    const parsed = avatarRuleSchema.parse(
      persistedRule({ verb: 'worktree.rm', effect: 'allowFloor', condition: 'someFutureCondition' })
    )
    expect(parsed.action?.effect).toBe('addIrreversible')
    expect(parsed.action?.condition).toBeUndefined()
    expect(
      floorLiftingRule([parsed], 'worktree.rm', CONTEXT, { conditionHolds: () => true })
    ).toBeNull()
  })

  it('never lets a rule with a malformed pattern lift the floor', () => {
    for (const pattern of [{ kind: 'regex', value: 'x' }, { kind: 'command' }, 'pnpm test', 7]) {
      const parsed = avatarRuleSchema.parse(
        persistedRule({ verb: 'approval.respond', effect: 'allowFloor', pattern })
      )
      expect(parsed.action?.effect).toBe('addIrreversible')
      expect(
        floorLiftingRule([parsed], 'approval.respond', CONTEXT, {
          pattern: { matches: () => true }
        })
      ).toBeNull()
    }
  })

  it('keeps a refuse rule a refuse even when its condition is unknown', () => {
    const parsed = avatarRuleSchema.parse(
      persistedRule({ verb: 'worktree.rm', effect: 'refuse', condition: 'someFutureCondition' })
    )
    expect(parsed.action?.effect).toBe('refuse')
  })

  it('treats null pattern and condition as absent', () => {
    const parsed = avatarRuleSchema.parse(
      persistedRule({ verb: 'worktree.rm', effect: 'allowFloor', pattern: null, condition: null })
    )
    expect(parsed.action).toEqual({ verb: 'worktree.rm', effect: 'allowFloor' })
  })

  it('keeps the question-only kinds a judgment rule covers, and drops kinds it does not know', () => {
    const parsed = avatarRuleSchema.parse(
      persistedRule(
        { verb: 'x', effect: 'allow' },
        {
          kind: 'judgment',
          action: null,
          coversKinds: ['ask', 'orchestration-gate', 'agent-tool-request', 'futureKind']
        }
      )
    )
    expect(parsed.coversKinds).toEqual(['ask', 'orchestration-gate', 'agent-tool-request'])
  })
})

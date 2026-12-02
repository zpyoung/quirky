import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import { agentSessionRecordFixture } from '../../../shared/agent-session-record.test-fixture'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillLaunch
} from '../../../shared/native-chat-shared-skills'
import { SharedSkillSessionRegistry } from '../shared-skills/shared-skill-session-registry'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import {
  pickedSkillUseItems,
  SkillUseLedger,
  StructuredAgentSessionSharedSkills
} from './structured-agent-session-shared-skills'

const PERSONAL = { kind: 'personal', label: 'Personal' } as const
const REVIEW_PATH = '/skills/review/SKILL.md'
const TURN = { kind: 'turn', turnItemId: 'turn-1' } as const

function launchOf(engine: NativeChatSkillEngine): SharedSkillLaunch {
  const skill: SharedSkill = {
    key: 'key:review',
    displayName: 'review',
    frontmatterName: 'review',
    description: 'reviews',
    source: PERSONAL,
    directoryPath: '/skills/review',
    skillFilePath: REVIEW_PATH,
    copies: [REVIEW_PATH],
    contentHash: 'hash',
    shared: true
  }
  return {
    view: {
      engine,
      channel: 'claude',
      entries: [{ skill, state: 'delivered', engineName: 'review' }]
    },
    bundle: null,
    snapshot: {
      builtAt: 1,
      entries: [{ key: 'key:review', contentHash: 'hash', state: 'delivered' }]
    },
    deliveryRefused: false
  }
}

function hostWith(provider: string, registry: SharedSkillSessionRegistry) {
  const republish = vi.fn()
  const record = { ...agentSessionRecordFixture(), provider }
  const store = { getRecord: (id: string) => (id === 'session-1' ? record : null) }
  const deps = { store, sharedSkills: { registry } }
  const skills = new StructuredAgentSessionSharedSkills({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view reads only the store's record lookup and the registry.
    deps: () => deps as unknown as StructuredAgentSessionHostDeps,
    republish
  })
  return { skills, republish }
}

function call(name: string, input: unknown): AgentJournalItemBody {
  return { kind: 'tool-call', name, input, state: 'running' }
}

describe('SkillUseLedger', () => {
  it('lets the agent use a skill once per turn', () => {
    const ledger = new SkillUseLedger()
    expect(ledger.claimAgent('s', TURN, REVIEW_PATH)).toBe(true)
    expect(ledger.claimAgent('s', TURN, REVIEW_PATH)).toBe(false)
    expect(ledger.claimAgent('s', { kind: 'turn', turnItemId: 'turn-2' }, REVIEW_PATH)).toBe(true)
  })

  it('suppresses the agent for a skill picked in the same turn', () => {
    const ledger = new SkillUseLedger()
    ledger.recordPicked('s', TURN, [REVIEW_PATH])
    expect(ledger.claimAgent('s', TURN, REVIEW_PATH)).toBe(false)
  })

  it('holds a pick made before its turn exists for the first turn that opens', () => {
    const ledger = new SkillUseLedger()
    ledger.recordPicked('s', { kind: 'thread' }, [REVIEW_PATH])
    expect(ledger.claimAgent('s', TURN, REVIEW_PATH)).toBe(false)
    expect(ledger.claimAgent('s', { kind: 'turn', turnItemId: 'turn-2' }, REVIEW_PATH)).toBe(true)
  })
})

describe('pickedSkillUseItems', () => {
  it('gives each pick one identity per submission and position', () => {
    const items = pickedSkillUseItems('m1', [
      { name: 'a', path: '/a', source: PERSONAL, origin: 'picked' },
      { name: 'b', path: '/b', source: PERSONAL, origin: 'picked' }
    ])
    expect(items.map((item) => item.identity)).toEqual([
      { provider: 'quirky', clientMessageId: 'skill-use:m1:0' },
      { provider: 'quirky', clientMessageId: 'skill-use:m1:1' }
    ])
  })
})

describe('StructuredAgentSessionSharedSkills', () => {
  it('merges a registered launch into the engine list and republishes when it changes', () => {
    const registry = new SharedSkillSessionRegistry()
    const { skills, republish } = hostWith('claude', registry)
    skills.start()
    expect(skills.mergeCommands('session-1', [{ name: 'compact', kind: 'command' }])).toEqual([
      { name: 'compact', kind: 'command' }
    ])

    registry.set('session-1', launchOf('claude'))
    expect(republish).toHaveBeenCalled()
    expect(
      skills
        .mergeCommands('session-1', [{ name: 'compact', kind: 'command' }])
        ?.map((row) => row.name)
    ).toEqual(['compact', 'review'])
    skills.close()
  })

  it('returns the same list for the same engine list and launch', () => {
    const registry = new SharedSkillSessionRegistry()
    const { skills } = hostWith('claude', registry)
    registry.set('session-1', launchOf('claude'))
    const commands = [{ name: 'compact', kind: 'command' as const }]
    expect(skills.mergeCommands('session-1', commands)).toBe(
      skills.mergeCommands('session-1', commands)
    )
  })

  describe('tool calls', () => {
    it('replaces a Claude Skill call with the skill-use row and drops its later updates', () => {
      const registry = new SharedSkillSessionRegistry()
      const { skills } = hostWith('claude', registry)
      registry.set('session-1', launchOf('claude'))
      const observe = skills.toolCallObserver('session-1')
      const identity = { provider: 'claude', sessionId: 'p', uuid: 't1' } as const

      const first = observe(identity, call('Skill', { skill: 'review' }), TURN)
      expect(first.keepOriginal).toBe(false)
      expect(first.add?.body).toMatchObject({ kind: 'skill-use', name: 'review', origin: 'agent' })
      expect(observe(identity, call('Skill', { skill: 'review' }), TURN)).toEqual({
        keepOriginal: false
      })
    })

    it('keeps the tool row and adds the item for another engine, once per turn', () => {
      const registry = new SharedSkillSessionRegistry()
      const { skills } = hostWith('pi', registry)
      registry.set('session-1', launchOf('pi'))
      const observe = skills.toolCallObserver('session-1')
      const read = call('read', { path: REVIEW_PATH })

      const first = observe({ provider: 'quirky', clientMessageId: 'a' } as const, read, TURN)
      expect(first.keepOriginal).toBe(true)
      expect(first.add?.body.path).toBe(REVIEW_PATH)
      expect(observe({ provider: 'quirky', clientMessageId: 'b' } as const, read, TURN)).toEqual({
        keepOriginal: true
      })
    })

    it('does not look again at a call it already read', () => {
      const registry = new SharedSkillSessionRegistry()
      const { skills } = hostWith('pi', registry)
      registry.set('session-1', launchOf('pi'))
      const observe = skills.toolCallObserver('session-1')
      const identity = { provider: 'quirky', clientMessageId: 'a' } as const
      observe(identity, call('read', { path: '/unrelated' }), TURN)
      expect(observe(identity, call('read', { path: REVIEW_PATH }), TURN)).toEqual({
        keepOriginal: true
      })
    })

    it('leaves a call alone when the owner picked the skill that turn', () => {
      const registry = new SharedSkillSessionRegistry()
      const { skills } = hostWith('pi', registry)
      registry.set('session-1', launchOf('pi'))
      skills.ledger.recordPicked('session-1', TURN, [REVIEW_PATH])
      const observe = skills.toolCallObserver('session-1')
      expect(
        observe(
          { provider: 'quirky', clientMessageId: 'a' } as const,
          call('read', { path: REVIEW_PATH }),
          TURN
        )
      ).toEqual({ keepOriginal: true })
    })
  })
})

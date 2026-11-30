import { describe, expect, it } from 'vitest'
import { AgentJournalItemBodySchema } from '../agent-session-journal-schemas'
import {
  BRAINSTORM_ITEM_ARMS,
  BRAINSTORM_ITEM_KINDS,
  brainstormStateIdentity,
  brainstormStepIdentity,
  isBrainstormItemKind,
  mockPinBlockId,
  parseBrainstormBlockId,
  specBlockId,
  stepBlockId,
  type AgentJournalBrainstormStateItem,
  type AgentJournalBrainstormStepItem
} from './brainstorm-journal-items'

const STEP_ITEM: AgentJournalBrainstormStepItem = {
  kind: 'brainstorm-step',
  brainstormId: '123e4567-e89b-12d3-a456-426614174000',
  stepId: '0004',
  step: {
    v: 1,
    kind: 'approaches',
    stage: 'approaches',
    title: 'Pick an approach',
    approaches: [
      {
        id: 'lean',
        title: 'Lean',
        summary_md: 's',
        recommended: true,
        pros: [],
        cons: [],
        sources: []
      },
      {
        id: 'full',
        title: 'Full',
        summary_md: 's',
        recommended: false,
        pros: [],
        cons: [],
        sources: []
      }
    ]
  },
  state: 'answered',
  answer: { kind: 'approaches', pick: 'lean', comment: 'Go lean' },
  answeredAt: '2026-11-30T10:00:00.000Z'
}

const STATE_ITEM: AgentJournalBrainstormStateItem = {
  kind: 'brainstorm-state',
  brainstormId: STEP_ITEM.brainstormId,
  title: 'A quieter inbox',
  slug: 'a-quieter-inbox',
  workspaceKind: 'folder',
  agentHasQuirk: true,
  stage: 'design',
  stages: ['context', 'gray-areas', 'questions', 'approaches', 'design', 'spec', 'hand-off'],
  readOnly: true,
  decisions: [
    {
      id: 'scope',
      stage: 'questions',
      area: 'Scope',
      label: 'Scope',
      value: 'Narrow',
      status: 'confirmed'
    },
    {
      id: 'sync',
      stage: 'gray-areas',
      area: 'Sync',
      label: 'Sync',
      value: 'Manual',
      status: 'assumed',
      note: 'Ask later'
    }
  ],
  threads: [
    {
      id: 'thread-1',
      blockId: 'step:0004:scope',
      stepId: '0004',
      messages: [{ from: 'owner', text: 'Why?', at: '2026-11-30T10:01:00.000Z' }],
      resolution: 'addressed'
    }
  ],
  status: {
    text: 'Drafting',
    stage: 'design',
    progress: '2 of 3',
    interruptible: true,
    startedAt: '2026-11-30T10:02:00.000Z'
  },
  research: 'ran',
  paused: { reason: 'usage-limit', resetsAt: '2026-11-30T15:00:00.000Z' },
  stalled: false,
  mocks: [{ version: 1, screens: 3, states: 5, gaps: 1 }],
  specPath: '/work/.quirky/brainstorms/a-quieter-inbox/logic.md',
  handedOff: { where: 'worktree', worktreeId: 'wt-1', sessionId: 'session-2' },
  done: false
}

describe('brainstorm journal items', () => {
  it.each([STEP_ITEM, STATE_ITEM])('reads a $kind body through the journal schema', (body) => {
    expect(AgentJournalItemBodySchema.parse(body)).toEqual(body)
  })

  it('keeps an open step whose payload a newer build extended', () => {
    const newer = {
      ...STEP_ITEM,
      state: 'open',
      step: { ...STEP_ITEM.step, kind: 'a-newer-step-kind', extra: { anything: true } },
      answer: undefined
    }
    expect(AgentJournalItemBodySchema.safeParse(newer).success).toBe(true)
  })

  it('refuses a step item with no brainstorm id or an unknown state', () => {
    expect(AgentJournalItemBodySchema.safeParse({ ...STEP_ITEM, brainstormId: '' }).success).toBe(
      false
    )
    expect(AgentJournalItemBodySchema.safeParse({ ...STEP_ITEM, state: 'lost' }).success).toBe(
      false
    )
  })

  it('reads a state item from a newer host by degrading each enum arm it does not know', () => {
    const newer = {
      ...STATE_ITEM,
      workspaceKind: 'remote',
      stage: 'research',
      stages: ['context', 'research', 'design'],
      decisions: [{ ...STATE_ITEM.decisions[0], stage: 'research', status: 'tentative' }],
      threads: [
        {
          ...STATE_ITEM.threads[0],
          messages: [{ from: 'system', text: 'hi', at: '2026-11-30T10:01:00.000Z' }],
          resolution: 'deferred'
        }
      ],
      status: { ...STATE_ITEM.status, stage: 'research' },
      research: 'partial',
      paused: { reason: 'quota' },
      handedOff: { where: 'cloud' }
    }
    const parsed = BRAINSTORM_ITEM_ARMS[1].parse(newer)
    expect(parsed).toMatchObject({
      workspaceKind: 'folder',
      stage: 'context',
      stages: ['context', 'design'],
      decisions: [{ stage: 'context', status: 'open' }],
      threads: [{ messages: [{ from: 'agent' }] }],
      paused: { reason: 'exited' },
      handedOff: { where: 'here' }
    })
    expect(parsed.research).toBeUndefined()
    expect(parsed.status?.stage).toBeUndefined()
    expect(parsed.threads[0]?.resolution).toBeUndefined()
  })

  it('still refuses a state item whose stage is not a string', () => {
    expect(AgentJournalItemBodySchema.safeParse({ ...STATE_ITEM, stage: 7 }).success).toBe(false)
    expect(AgentJournalItemBodySchema.safeParse({ ...STATE_ITEM, stages: [null] }).success).toBe(
      false
    )
  })

  it('names exactly the two kinds a client without the capability must not be sent', () => {
    expect([...BRAINSTORM_ITEM_KINDS]).toEqual(['brainstorm-step', 'brainstorm-state'])
    expect(isBrainstormItemKind('brainstorm-state')).toBe(true)
    expect(isBrainstormItemKind('visual')).toBe(false)
  })

  it('keys a step per step and the state per brainstorm, so each revises in place', () => {
    expect(brainstormStepIdentity('b-1', '0004')).toEqual({
      provider: 'quirky',
      clientMessageId: 'brainstorm-step:b-1:0004'
    })
    expect(brainstormStateIdentity('b-1')).toEqual({
      provider: 'quirky',
      clientMessageId: 'brainstorm-state:b-1'
    })
  })
})

describe('brainstorm block ids', () => {
  it('round-trips a step block', () => {
    expect(parseBrainstormBlockId(stepBlockId('0004', 'scope'))).toEqual({
      kind: 'step',
      stepId: '0004',
      blockKey: 'scope'
    })
  })

  it('round-trips a spec section', () => {
    expect(parseBrainstormBlockId(specBlockId('goal'))).toEqual({ kind: 'spec', sectionId: 'goal' })
  })

  it('round-trips a mock pin with its position', () => {
    const pin = { version: 2, screen: 'home', state: 'empty', pin: 'p1', xPct: 12, yPct: 80 }
    expect(mockPinBlockId(pin)).toBe('mock:v2/home/empty/p1/x12-y80')
    expect(parseBrainstormBlockId(mockPinBlockId(pin))).toEqual({ kind: 'mock', ...pin })
  })

  it.each(['', 'step:0004', 'mock:v2/home/empty/p1', 'mock:vx/home/empty/p1/x1-y2', 'note:1'])(
    'does not read %j as a block id',
    (text) => {
      expect(parseBrainstormBlockId(text)).toBeNull()
    }
  )
})

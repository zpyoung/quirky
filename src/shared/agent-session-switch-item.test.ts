import { describe, expect, it } from 'vitest'
import { isAdmissibleAgentJournalItemBody } from './agent-session-journal-schemas'
import { isV1ChatItemKind } from './agent-session-journal-v1-items'
import {
  AGENT_JOURNAL_SWITCH_ITEM_ARM,
  isRewindUndoItemIdentity,
  rewindUndoItemIdentity,
  switchItemAgentLabel,
  switchItemDowngradeText,
  switchItemIdentity,
  type AgentJournalSwitchItem
} from './agent-session-switch-item'
import { projectStructuredItemToNativeChat } from './structured-agent-session-projection'

const SENT_TEXT = { head: 'Handoff body', byteLength: 12, digest: 'abc123', truncated: false }

function switchItem(overrides: Partial<AgentJournalSwitchItem> = {}): AgentJournalSwitchItem {
  return {
    kind: 'switch',
    fromAgent: 'claude',
    toAgent: 'codex',
    fromSegmentId: 'seg_a',
    toSegmentId: 'seg_b',
    resumed: false,
    permission: null,
    handoff: { state: 'pending' },
    origin: 'switch',
    ...overrides
  }
}

describe('the switch journal item', () => {
  it.each([
    ['pending', { state: 'pending' }],
    [
      'sent in full',
      {
        state: 'sent',
        kind: 'full',
        text: SENT_TEXT,
        turnsIncluded: 4,
        turnsTotal: 4,
        tokens: 900,
        transcriptPath: null
      }
    ],
    [
      'sent as a catch-up with a transcript file',
      {
        state: 'sent',
        kind: 'catch-up',
        text: SENT_TEXT,
        turnsIncluded: 2,
        turnsTotal: 6,
        tokens: 300,
        transcriptPath: '/scratch/handoff-transcript.md'
      }
    ],
    ['a fresh start that could not resume', { state: 'fresh-fallback', reason: 'not-resumable' }],
    ['a fresh start without the account', { state: 'fresh-fallback', reason: 'account-gone' }],
    [
      'a fresh start when the catch-up was too large',
      { state: 'fresh-fallback', reason: 'catch-up-too-large' }
    ]
  ])('accepts a handoff that is %s', (_name, handoff) => {
    const item = { ...switchItem(), handoff }
    expect(AGENT_JOURNAL_SWITCH_ITEM_ARM.safeParse(item).success).toBe(true)
    expect(isAdmissibleAgentJournalItemBody(item)).toBe(true)
  })

  it('accepts a permission change, a resumed switch, and a rewind or fork origin', () => {
    for (const item of [
      switchItem({ permission: { from: 'accept-edits', to: 'ask' } }),
      switchItem({ resumed: true }),
      switchItem({ origin: 'rewind' }),
      switchItem({ origin: 'fork' })
    ]) {
      expect(isAdmissibleAgentJournalItemBody(item)).toBe(true)
    }
  })

  it.each([
    ['an unknown handoff state', { handoff: { state: 'queued' } }],
    [
      'a sent handoff with no text',
      {
        handoff: {
          state: 'sent',
          kind: 'full',
          turnsIncluded: 1,
          turnsTotal: 1,
          tokens: 1,
          transcriptPath: null
        }
      }
    ],
    [
      'a sent handoff of an unknown kind',
      {
        handoff: {
          state: 'sent',
          kind: 'partial',
          text: SENT_TEXT,
          turnsIncluded: 1,
          turnsTotal: 1,
          tokens: 1,
          transcriptPath: null
        }
      }
    ],
    [
      'a sent handoff with a negative count',
      {
        handoff: {
          state: 'sent',
          kind: 'full',
          text: SENT_TEXT,
          turnsIncluded: -1,
          turnsTotal: 1,
          tokens: 1,
          transcriptPath: null
        }
      }
    ],
    [
      'a fresh fallback with an unknown reason',
      { handoff: { state: 'fresh-fallback', reason: 'lost' } }
    ],
    ['a permission that is not a mode', { permission: { from: 'ask', to: 'yolo' } }],
    ['a permission missing a side', { permission: { from: 'ask' } }],
    ['an unknown origin', { origin: 'import' }],
    ['no resumed flag', { resumed: undefined }],
    ['an empty target agent', { toAgent: '' }],
    ['an empty segment id', { toSegmentId: '' }]
  ])('rejects %s', (_name, overrides) => {
    const item = { ...switchItem(), ...overrides }
    expect(AGENT_JOURNAL_SWITCH_ITEM_ARM.safeParse(item).success).toBe(false)
    expect(isAdmissibleAgentJournalItemBody(item)).toBe(false)
  })

  it('is not a v1 chat item, so older v1 readers get the downgrade instead of an unknown kind', () => {
    expect(isV1ChatItemKind('switch')).toBe(false)
  })

  it('numbers its identity from the ordinal it is given', () => {
    expect(switchItemIdentity(1)).toEqual({ provider: 'quirky', clientMessageId: 'switch:1' })
    expect(switchItemIdentity(12)).toEqual({ provider: 'quirky', clientMessageId: 'switch:12' })
  })

  it('keeps the identity saved undo rows have, and tells it from a switch', () => {
    const undo = rewindUndoItemIdentity('operation-1')
    expect(undo).toEqual({ provider: 'quirky', clientMessageId: 'rewind-undo:operation-1' })
    expect(isRewindUndoItemIdentity(undo)).toBe(true)
    expect(isRewindUndoItemIdentity(switchItemIdentity(1))).toBe(false)
  })
})

describe('the words for a switch', () => {
  const label = (agent: string) => agent.toUpperCase()

  it('names both agents with the label it is given', () => {
    expect(switchItemDowngradeText(switchItem(), label)).toBe('Switched CLAUDE → CODEX')
  })

  it('falls back to the catalog name, and to the raw id for an agent it does not list', () => {
    expect(switchItemAgentLabel('claude')).toBe('Claude')
    expect(switchItemAgentLabel('omp')).toBe('OMP')
    expect(switchItemAgentLabel('brand-new-agent')).toBe('brand-new-agent')
    expect(switchItemAgentLabel('toString')).toBe('toString')
    expect(switchItemDowngradeText(switchItem({ toAgent: 'omp' }), switchItemAgentLabel)).toBe(
      'Switched Claude → OMP'
    )
  })

  it('draws as a system row in the shared projection', () => {
    const projected = projectStructuredItemToNativeChat({
      itemId: 'item-switch-1',
      revision: 1,
      sequence: 4,
      observedAt: 1_000,
      body: switchItem()
    })
    expect(projected?.role).toBe('system')
    expect(projected?.blocks).toEqual([{ type: 'text', text: 'Switched Claude → Codex' }])
  })
})

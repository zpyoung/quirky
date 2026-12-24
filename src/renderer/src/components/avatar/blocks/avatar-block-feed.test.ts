import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AvatarLogEntry, AvatarRule } from '../../../../../shared/avatar/avatar-types'
import type { ChatBlock, ChatTurn, RenderItemOf } from '../../chat/chat-turns'
import { interleaveAvatarFeed } from './avatar-block-feed'

// local wall-clock times, so day boundaries follow the machine's own timezone like the pane does
const at = (day: number, hour: number, minute = 0): number =>
  new Date(2026, 11, day, hour, minute).getTime()

function turn(key: string, startedAt: number, blocks: ChatBlock[] = []): ChatTurn {
  return {
    key,
    at: startedAt,
    startedAt,
    user: null,
    blocks,
    end: null,
    agent: 'claude',
    beforeSwitch: false,
    switched: false,
    laterTurns: 0,
    recordRunning: false,
    turnId: null
  }
}

let seq = 0
function entry(
  kind: AvatarLogEntry['kind'],
  when: number,
  body: Record<string, unknown> = {}
): AvatarLogEntry {
  seq += 1
  return { seq, id: `log_${seq}`, at: when, kind, target: null, body }
}

function rule(overrides: Partial<AvatarRule>): AvatarRule {
  return {
    id: 'arule_1',
    text: 'Restart failed loops without asking',
    kind: 'judgment',
    action: null,
    scope: { kind: 'global', id: null },
    coversKinds: ['failed'],
    state: 'proposed',
    createdBy: 'avatar',
    createdAt: at(4, 10),
    confirmedAt: null,
    removedAt: null,
    ...overrides
  }
}

const NO_JOURNAL: Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'>[] = []

function types(turnOf: ChatTurn): string[] {
  return turnOf.blocks.map((block) => block.type)
}

describe('interleaveAvatarFeed', () => {
  it('opens the first turn of each local day with a divider, and only those turns', () => {
    const turns = [turn('t1', at(4, 9)), turn('t2', at(4, 15)), turn('t3', at(5, 8, 30))]
    const placed = interleaveAvatarFeed(turns, { state: null, rules: null, log: [] }, NO_JOURNAL)
    expect(placed.map(types)).toEqual([['avatar-day'], [], ['avatar-day']])
    const day = placed[2].blocks[0]
    expect(day.type === 'avatar-day' && day.dayStart).toBe(new Date(2026, 11, 5).getTime())
  })

  it('counts the log since the turn before the new day, never the model text', () => {
    const log = [
      entry('action', at(4, 14), { verb: 'worktree_create' }),
      entry('action', at(4, 16), { verb: 'loop_pause' }),
      entry('action', at(4, 22), { verb: 'avatar_rule_add', ruleId: 'arule_1' }),
      entry('passed', at(5, 2), { batchId: 'abat_1', itemIds: ['itm_1', 'itm_2', 'itm_3'] }),
      entry('settled-for-you', at(5, 3), { itemId: 'itm_4', ruleId: 'arule_1', actions: [] }),
      entry('refused', at(5, 4), { code: 'avatar_rule_refused' }),
      entry('user-acted', at(5, 6), { method: 'loops:stop' }),
      entry('action', at(5, 9), { verb: 'loop_resume' })
    ]
    const turns = [turn('t1', at(4, 9)), turn('t2', at(4, 15)), turn('t3', at(5, 8, 30))]
    const placed = interleaveAvatarFeed(turns, { state: null, rules: null, log }, NO_JOURNAL)

    const first = placed[0].blocks[0]
    expect(first.type === 'avatar-day' && first.recap).toEqual({
      since: null,
      actions: 0,
      passed: 0,
      settled: 0,
      refused: 0,
      youActed: 0
    })
    const morning = placed[2].blocks[0]
    // from t2's start: the loop pause, the batch of three, one settled, one refused, one by you;
    // the rule add is a rule row, and the 09:00 action comes after the divider
    expect(morning.type === 'avatar-day' && morning.recap).toEqual({
      since: at(4, 15),
      actions: 1,
      passed: 3,
      settled: 1,
      refused: 1,
      youActed: 1
    })
  })

  it('places log and rule rows in the turn open when they happened', () => {
    const log = [
      entry('action', at(4, 9, 12), { verb: 'worktree_create' }),
      entry('passed', at(4, 15, 5), { batchId: 'abat_1', itemIds: ['itm_1'] }),
      entry('settled-for-you', at(4, 15, 10), { itemId: 'itm_2', ruleId: 'arule_2' }),
      entry('user-acted', at(4, 15, 20), { itemId: 'itm_9', reopenedItemId: 'itm_2' })
    ]
    const rules = {
      rules: [
        rule({ id: 'arule_1', createdAt: at(4, 9, 30) }),
        rule({
          id: 'arule_2',
          state: 'active',
          createdAt: at(4, 9, 31),
          confirmedAt: at(4, 15, 1)
        }),
        rule({ id: 'arule_3', state: 'removed', createdAt: at(4, 9, 32) })
      ],
      workstreamRules: []
    }
    const turns = [turn('t1', at(4, 9)), turn('t2', at(4, 15))]
    const placed = interleaveAvatarFeed(turns, { state: null, rules, log }, NO_JOURNAL)
    expect(placed.map(types)).toEqual([
      ['avatar-day', 'avatar-action'],
      ['avatar-rule-confirm', 'avatar-batch', 'avatar-settled', 'avatar-rule-suggestion']
    ])
    const settled = placed[1].blocks[2]
    expect(settled.type === 'avatar-settled' && settled.reopened).toBe(true)
  })

  it('keeps an old proposed rule after the latest user message, even outside loaded history', () => {
    const yes = turn('yes', at(23, 12, 20))
    yes.user = {
      itemId: 'user-yes',
      revision: 1,
      sequence: 1,
      observedAt: yes.at,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Yes to the digest start rule' }]
      }
    }
    const proposal = rule({
      text: 'Start the digest service the normal way, never with HOME= set in front of the command. Tell any agent that will start or restart it. Proposed after reading the pending questions.',
      createdAt: at(23, 12)
    })
    const feed = { state: null, rules: { rules: [proposal], workstreamRules: [] }, log: [] }
    const placed = interleaveAvatarFeed([turn('earlier', at(23, 12, 10)), yes], feed, NO_JOURNAL)
    expect(types(placed[0])).not.toContain('avatar-rule-suggestion')
    expect(placed[1].user).toBe(yes.user)
    expect(placed[1].blocks.at(-1)).toEqual({ type: 'avatar-rule-suggestion', rule: proposal })
    const confirmed = { ...proposal, state: 'active' as const, confirmedAt: at(23, 12, 22) }
    const after = interleaveAvatarFeed(
      [yes],
      { ...feed, rules: { rules: [confirmed], workstreamRules: [] } },
      NO_JOURNAL
    )
    expect(types(after[0])).toEqual(['avatar-day', 'avatar-rule-confirm'])
  })

  it('leaves out rows older than the first turn', () => {
    const log = [entry('action', at(3, 23), { verb: 'worktree_create' })]
    const placed = interleaveAvatarFeed(
      [turn('t1', at(4, 9))],
      { state: null, rules: null, log },
      NO_JOURNAL
    )
    expect(types(placed[0])).toEqual(['avatar-day'])
  })

  it('turns context-clear status rows into refreshed dividers', () => {
    const clear: RenderItemOf<'status'> = {
      itemId: 'status-1',
      revision: 1,
      sequence: 4,
      observedAt: at(4, 15, 20),
      body: {
        kind: 'status',
        text: 'Context cleared',
        contextClear: { operationId: 'op-1', afterFence: 3, clearedAt: at(4, 15, 20) }
      }
    }
    const placed = interleaveAvatarFeed(
      [
        {
          ...turn('t1', at(4, 15), [{ type: 'status', item: clear }]),
          user: {
            ...clear,
            itemId: 'user-1',
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'Check my jobs' }]
            }
          }
        }
      ],
      { state: null, rules: null, log: [] },
      NO_JOURNAL
    )
    expect(placed[0].blocks[1]).toEqual({
      type: 'avatar-refreshed',
      itemId: 'status-1',
      at: at(4, 15, 20)
    })
  })
})

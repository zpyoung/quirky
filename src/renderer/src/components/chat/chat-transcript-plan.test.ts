import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import { projectChatTurns } from './chat-turns'
import { planChatTranscript, type ChatTranscriptPlan } from './chat-transcript-plan'

let sequence = 0

function row(
  itemId: string,
  body: AgentJournalItemBody,
  extra: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  sequence += 1
  return { itemId, revision: 1, body, sequence, observedAt: 1000 + sequence, ...extra }
}

const user = (itemId: string) =>
  row(itemId, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'ship it' }] })

const reply = (itemId: string, ...texts: string[]) =>
  row(itemId, {
    kind: 'message',
    role: 'assistant',
    blocks: texts.map((text) => ({ type: 'text' as const, text }))
  })

const call = (itemId: string) =>
  row(itemId, {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'ls' },
    callId: itemId,
    state: 'completed'
  })

/** Each planned row as what it draws: `user`, `prose:<itemId>`, `run:<itemIds>`, `stamp`. */
function drawn(plan: ChatTranscriptPlan, turnKey: string): string[] {
  return (plan.rowsByTurn.get(turnKey) ?? []).map((planned) => {
    if (planned.kind === 'stamp') {
      return 'stamp'
    }
    if (planned.kind === 'run') {
      return `run:${planned.stepKeys
        .map((key) => {
          const source = plan.sources.get(key)
          return source?.kind === 'call' ? source.call.itemId : '?'
        })
        .join(',')}`
    }
    const source = plan.sources.get(planned.sourceKey)
    if (source?.kind === 'user') {
      return 'user'
    }
    return source?.kind === 'block' && source.block.type === 'prose'
      ? `prose:${source.block.itemId}`
      : planned.kind
  })
}

describe('planChatTranscript', () => {
  it('draws prose as bubbles with one run between the first two (SC-1)', () => {
    sequence = 0
    const turns = projectChatTurns(
      [
        user('u1'),
        reply('a1', 'Reading how native chat ships skills.'),
        call('c1'),
        call('c2'),
        call('c3'),
        reply('a2', 'The map confirms it.'),
        reply('a3', 'Here is the answer.')
      ],
      { sessionAgent: 'claude' }
    )
    const plan = planChatTranscript(turns, { sessionId: 's1', epoch: 1 })
    expect(drawn(plan, 'turn-u1')).toEqual([
      'stamp',
      'user',
      'prose:a1',
      'run:c1,c2,c3',
      'prose:a2',
      'prose:a3'
    ])
  })

  it('keeps both of two workstream entries logged at the same moment', () => {
    sequence = 0
    const entry = (subject: string) => ({
      type: 'workstream-activity' as const,
      entry: {
        at: '2026-12-11T10:00:00.000Z',
        kind: 'worker-done' as const,
        summary: `${subject} finished`,
        subject
      }
    })
    const turns = projectChatTurns([user('u1'), reply('a1', 'Done.')], {
      sessionAgent: 'claude'
    }).map((turn) => ({ ...turn, blocks: [...turn.blocks, entry('wt-a'), entry('wt-b')] }))
    const plan = planChatTranscript(turns, { sessionId: 's1', epoch: 1 })
    const rows = (plan.rowsByTurn.get('turn-u1') ?? []).flatMap((planned) => {
      const source = planned.kind === 'stamp' ? undefined : plan.sources.get(planned.key)
      return source?.kind === 'block' && source.block.type === 'workstream-activity'
        ? [{ key: planned.key, subject: source.block.entry.subject }]
        : []
    })
    expect(rows.map((drawnRow) => drawnRow.subject)).toEqual(['wt-a', 'wt-b'])
    expect(new Set(rows.map((drawnRow) => drawnRow.key)).size).toBe(2)
  })

  it('draws each pending bot draft as its own card, keyed by draft (QRK-709)', () => {
    sequence = 0
    const draft = (id: string, createdAt: number) => ({
      type: 'avatar-bot-draft' as const,
      draft: {
        id,
        name: 'Nightly report',
        instructions: 'Post the nightly numbers.',
        channels: [],
        schedule: null,
        template: null,
        createdAt,
        state: 'pending' as const
      }
    })
    const turns = projectChatTurns([user('u1'), reply('a1', 'Done.')], {
      sessionAgent: 'claude'
    }).map((turn) => ({
      ...turn,
      blocks: [...turn.blocks, draft('bd-1', 3000), draft('bd-2', 4000)]
    }))
    const plan = planChatTranscript(turns, { sessionId: 's1', epoch: 1 })
    expect(drawn(plan, 'turn-u1')).toEqual(['stamp', 'user', 'prose:a1', 'card', 'card'])
    const keys = (plan.rowsByTurn.get('turn-u1') ?? []).flatMap((planned) => {
      const source = planned.kind === 'stamp' ? undefined : plan.sources.get(planned.key)
      return source?.kind === 'block' && source.block.type === 'avatar-bot-draft'
        ? [planned.key]
        : []
    })
    expect(new Set(keys).size).toBe(2)
  })

  it('keeps a bubble key when the reply grows a second block', () => {
    sequence = 0
    const scope = { sessionId: 's1', epoch: 1 }
    const before = planChatTranscript(
      projectChatTurns([user('u1'), reply('a1', 'First.')], { sessionAgent: 'claude' }),
      scope
    )
    sequence = 0
    const after = planChatTranscript(
      projectChatTurns([user('u1'), reply('a1', 'First.', 'Second.')], { sessionAgent: 'claude' }),
      scope
    )
    const bubbles = (plan: ChatTranscriptPlan) =>
      (plan.rowsByTurn.get('turn-u1') ?? []).filter((planned) => planned.kind === 'bubble')
    expect(bubbles(after)).toHaveLength(3)
    expect(bubbles(after).slice(0, 2)).toEqual(bubbles(before))
  })

  it('keeps open prompts out of the stream and places each receipt where it was asked (SC-13, SC-14)', () => {
    const resolution = (state: 'pending' | 'resolved' | 'cancelled', optionId: string | null) => ({
      state,
      selectedOptionId: optionId,
      resolvedBy: state === 'pending' ? null : 'phone',
      resolvedAt: state === 'pending' ? null : 2000
    })
    const approval = (state: 'pending' | 'resolved' | 'cancelled') =>
      row(
        'p1',
        {
          kind: 'approval',
          title: 'Run a command',
          detail: 'pnpm vitest run src/main/native-chat/shared-skills',
          options: [
            { id: 'allow', label: 'Allow' },
            { id: 'deny', label: 'Deny' }
          ],
          resolution: resolution(state, state === 'resolved' ? 'allow' : null)
        },
        { agentId: 'T3' }
      )
    const question = (state: 'pending' | 'resolved') =>
      row('q1', {
        kind: 'question',
        question: 'What should unified skills mean?',
        options: [{ id: 'picker', label: 'Library and picker' }],
        resolution: resolution(state, state === 'resolved' ? 'picker' : null)
      })
    const planOf = (items: AgentJournalRenderItem[]) => {
      sequence = 0
      const plan = planChatTranscript(projectChatTurns(items, { sessionAgent: 'claude' }), {
        sessionId: 's1',
        epoch: 1
      })
      return (plan.rowsByTurn.get('turn-u1') ?? []).flatMap((planned) => {
        if (planned.kind === 'stamp' || planned.kind === 'bubble') {
          return []
        }
        const name = (key: string): string => {
          const source = plan.sources.get(key)
          return source?.kind === 'call'
            ? source.call.itemId
            : source?.kind === 'block' && source.block.type === 'ask'
              ? `ask:${source.block.item.itemId}`
              : '?'
        }
        return [
          planned.kind === 'run'
            ? `run:${planned.stepKeys.map(name).join(',')}`
            : `${planned.kind}:${name(planned.sourceKey)}`
        ]
      })
    }
    const items = (
      approvalState: 'pending' | 'resolved' | 'cancelled',
      asked: 'pending' | 'resolved'
    ) => {
      sequence = 0
      return [
        user('u1'),
        call('c1'),
        approval(approvalState),
        call('c2'),
        question(asked),
        call('c3')
      ]
    }
    expect(planOf(items('pending', 'pending'))).toEqual(['run:c1,c2,c3'])
    // resolved from another client: the subagent's approval is a step of its own scope
    expect(planOf(items('resolved', 'resolved'))).toEqual([
      'run:c1',
      'run:ask:p1',
      'run:c2',
      'card:ask:q1',
      'run:c3'
    ])
    expect(planOf(items('cancelled', 'pending'))).toEqual(['run:c1', 'run:ask:p1', 'run:c2,c3'])
  })

  it('keeps a test command and its failure in one run, without a second card (SC-5)', () => {
    sequence = 0
    const test = (itemId: string, callId: string, state: 'passed' | 'failed') =>
      row(itemId, {
        kind: 'test-result',
        callId,
        command: 'pnpm vitest run',
        state,
        ...(state === 'failed' ? { failed: 1, tail: 'FAIL shared-skills.test.ts' } : {})
      })
    const turns = projectChatTurns(
      [
        user('u1'),
        reply('a1', 'Running the checks.'),
        call('c1'),
        test('t1', 'c1', 'passed'),
        call('c2'),
        test('t2', 'c2', 'failed'),
        call('c3'),
        test('t3', 'elsewhere', 'passed'),
        reply('a2', 'One check failed.')
      ],
      { sessionAgent: 'claude' }
    )
    const plan = planChatTranscript(turns, { sessionId: 's1', epoch: 1 })
    // a result for a call this turn doesn't draw has no step to fold into, so it keeps its card
    expect(drawn(plan, 'turn-u1')).toEqual([
      'stamp',
      'user',
      'prose:a1',
      'run:c1,c2,c3',
      'card',
      'prose:a2'
    ])
  })
})

import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import { projectChatTurns } from './chat-turns'
import { planChatTranscript, type ChatTranscriptPlan } from './chat-transcript-plan'
import { chatWorkRunSteps } from './chat-work-run-steps'
import { nativeChatWorkRunDisclosure } from '../../../../shared/native-chat-work-run-disclosure'
import { summarizeNativeChatWorkRun } from '../../../../shared/native-chat-work-run-summary'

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

  it("carries a failed test verdict into its call's step when the command exited 0 (SC-5)", () => {
    // `pytest || true` with one failed test: the host derives a failed verdict from the counts
    const runSteps = (verdictAgent?: string) => {
      sequence = 0
      const turns = projectChatTurns(
        [
          user('u1'),
          call('c0'),
          row('c1', {
            kind: 'tool-call',
            name: 'Bash',
            input: { command: 'pytest || true' },
            callId: 'toolu_1',
            state: 'completed',
            exitCode: 0
          }),
          row(
            't1',
            {
              kind: 'test-result',
              callId: 'toolu_1',
              command: 'pytest || true',
              state: 'failed',
              failed: 1,
              passed: 4
            },
            verdictAgent === undefined ? {} : { agentId: verdictAgent }
          ),
          reply('a1', 'All set.')
        ],
        { sessionAgent: 'claude' }
      )
      const plan = planChatTranscript(turns, { sessionId: 's1', epoch: 1 })
      const run = plan.rowsByTurn.get('turn-u1')?.find((planned) => planned.kind === 'run')
      return {
        drawn: drawn(plan, 'turn-u1'),
        steps: chatWorkRunSteps(run?.kind === 'run' ? run.stepKeys : [], plan.sources, true)
      }
    }
    const { drawn: rows, steps } = runSteps()
    expect(rows).toEqual(['stamp', 'user', 'run:c0,c1', 'prose:a1'])
    expect(steps[1]).toMatchObject({ exitCode: 0, testFailed: true, failedTests: 1 })
    expect(summarizeNativeChatWorkRun(steps).failed).toBe(1)
    expect(
      nativeChatWorkRunDisclosure({
        steps,
        live: false,
        workDetail: 'compact',
        override: undefined
      }).visible
    ).toEqual([steps[1]?.key])
    // a subagent's result for the same call id names a call of its own, not the root's
    expect(runSteps('T3').steps[1]).not.toHaveProperty('testFailed')
  })

  it("folds a verdict written after a later message into its own turn's step, not a reused call id's (SC-5)", () => {
    sequence = 0
    const inTurn = (turnItemId: string) => ({
      turnScope: { kind: 'turn' as const, turnItemId }
    })
    const pytest = (itemId: string, turnItemId: string) =>
      row(
        itemId,
        {
          kind: 'tool-call',
          name: 'Bash',
          input: { command: 'pytest || true' },
          callId: 'toolu_1',
          state: 'completed',
          exitCode: 0
        },
        inTurn(turnItemId)
      )
    // the owner sends again while `pytest || true` runs; its verdict lands after that message
    const turns = projectChatTurns(
      [
        user('u1'),
        pytest('c1', 'turn-1'),
        user('u2'),
        row(
          't1',
          {
            kind: 'test-result',
            callId: 'toolu_1',
            command: 'pytest || true',
            state: 'failed',
            failed: 1,
            passed: 4
          },
          inTurn('turn-1')
        ),
        pytest('c2', 'turn-2')
      ],
      { sessionAgent: 'claude' }
    )
    const plan = planChatTranscript(turns, { sessionId: 's1', epoch: 1 })
    const stepsOf = (turnKey: string) => {
      const run = plan.rowsByTurn.get(turnKey)?.find((planned) => planned.kind === 'run')
      return chatWorkRunSteps(run?.kind === 'run' ? run.stepKeys : [], plan.sources, true)
    }
    expect(stepsOf('turn-u1')[0]).toMatchObject({ exitCode: 0, testFailed: true, failedTests: 1 })
    expect(stepsOf('turn-u2')[0]).not.toHaveProperty('testFailed')
    expect(drawn(plan, 'turn-u2').filter((kind) => kind !== 'stamp')).toEqual(['user', 'run:c2'])
  })
})

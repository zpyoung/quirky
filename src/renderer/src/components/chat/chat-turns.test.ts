import { beforeEach, describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import { chatBlockRowKind } from './chat-block-row-kind'
import { projectChatTurns } from './chat-turns'

let sequence = 0

function row(
  itemId: string,
  body: AgentJournalItemBody,
  extra: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  sequence += 1
  return { itemId, revision: 1, body, sequence, observedAt: 1000 + sequence, ...extra }
}

const user = (itemId: string, text = 'fix the date parser') =>
  row(itemId, { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] })

const reply = (itemId: string, text: string, state?: 'running' | 'completed') =>
  row(itemId, {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    ...(state ? { state } : {})
  })

const callBody = (
  callId: string,
  state: 'running' | 'completed' | 'failed',
  name = 'Read'
): AgentJournalItemBody => ({
  kind: 'tool-call',
  name,
  input: { file_path: '/a.ts' },
  callId,
  state
})

const call = (
  itemId: string,
  callId: string,
  state: 'running' | 'completed' | 'failed',
  name = 'Read'
) => row(itemId, callBody(callId, state, name))

const options = { sessionAgent: 'claude' }

describe('projectChatTurns', () => {
  beforeEach(() => {
    sequence = 0
  })

  it('keeps a late CI result in the turn that pushed the commit', () => {
    const review = row(
      'ci-1',
      {
        kind: 'status',
        presentation: 'review-checks-passed',
        text: `https://github.com/owner/repo/pull/42\n${'a'.repeat(40)}`
      },
      { turnScope: { kind: 'turn', turnItemId: 'turn-1' } }
    )
    const turns = projectChatTurns(
      [
        user('u1'),
        reply('a1', 'Pushed the fix.'),
        row('turn-1', { kind: 'turn', turnId: 'turn-1', state: 'completed', userItemId: 'u1' }),
        user('u2'),
        reply('a2', 'A different reply.'),
        review
      ],
      options
    )

    expect(turns[0]?.blocks.at(-1)).toEqual({ type: 'status', item: review })
    expect(turns[1]?.blocks.map((block) => block.type)).toEqual(['prose'])
  })

  it('shapes a turn as message, folded activity, prose, changes and test result in order', () => {
    const items = [
      user('u1'),
      call('c1', 'call-1', 'completed'),
      call('c2', 'call-2', 'completed'),
      row('d1', { kind: 'diff', path: 'parse-date.ts', patch: patch() }),
      row('t1', {
        kind: 'test-result',
        callId: 'call-3',
        command: 'pnpm test',
        state: 'passed',
        passed: 41,
        failed: 0
      }),
      reply('a1', 'Fixed it.'),
      row('tc1', {
        kind: 'turn-changes',
        turnId: 'turn-1',
        source: 'git-tree',
        fromTree: 'A',
        toTree: 'B',
        files: [{ path: 'parse-date.ts', status: 'modified', added: 3, removed: 1 }]
      }),
      row('turn-1', { kind: 'turn', turnId: 'turn-1', state: 'completed', userItemId: 'u1' })
    ]
    const turns = projectChatTurns(items, options)
    expect(turns).toHaveLength(1)
    const [turn] = turns
    expect(turn?.user?.itemId).toBe('u1')
    expect(turn?.blocks.map((block) => block.type)).toEqual([
      'activity',
      'file-change',
      'test-result',
      'prose',
      'changes'
    ])
    const activity = turn?.blocks[0]
    expect(activity?.type === 'activity' && activity.calls).toHaveLength(2)
    expect(turn?.end).toEqual({ state: 'done' })
  })

  it('merges a running call with its completion by callId', () => {
    const items = [
      user('u1'),
      call('c1', 'call-1', 'running'),
      call('c1-done', 'call-1', 'completed')
    ]
    const [turn] = projectChatTurns(items, options)
    expect(turn?.blocks).toHaveLength(1)
    const block = turn?.blocks[0]
    if (block?.type !== 'activity') {
      throw new Error('expected an activity block')
    }
    expect(block.calls).toHaveLength(1)
    expect(block.calls[0]?.itemId).toBe('c1-done')
  })

  it('keeps a failed call in its turn when a later turn reuses its call id', () => {
    const inTurn = (turnItemId: string) => ({
      turnScope: { kind: 'turn' as const, turnItemId }
    })
    const testResult = (itemId: string, state: 'passed' | 'failed', turnItemId: string) =>
      row(
        itemId,
        {
          kind: 'test-result',
          callId: 'call_0',
          command: 'pnpm test',
          state,
          passed: state === 'passed' ? 3 : 2,
          failed: state === 'passed' ? 0 : 1
        },
        inTurn(turnItemId)
      )
    const turns = projectChatTurns(
      [
        user('u1'),
        row('c1', callBody('call_0', 'running'), inTurn('turn-1')),
        row('c1-done', callBody('call_0', 'failed'), inTurn('turn-1')),
        testResult('t1', 'failed', 'turn-1'),
        user('u2'),
        row('c2', callBody('call_0', 'completed'), inTurn('turn-2')),
        testResult('t2', 'passed', 'turn-2')
      ],
      options
    )
    const callsOf = (index: number) =>
      turns[index]?.blocks.flatMap((block) =>
        block.type === 'activity'
          ? block.calls.map((item) => [item.itemId, item.body.state])
          : block.type === 'test-result'
            ? [[block.item.itemId, block.item.body.state]]
            : []
      )
    expect(callsOf(0)).toEqual([
      ['c1-done', 'failed'],
      ['t1', 'failed']
    ])
    expect(callsOf(1)).toEqual([
      ['c2', 'completed'],
      ['t2', 'passed']
    ])
  })

  it('reads a turn from the user message before it when the host states none', () => {
    const turns = projectChatTurns(
      [user('u1'), call('c1', 'call_0', 'failed'), user('u2'), call('c2', 'call_0', 'completed')],
      options
    )
    expect(
      turns.map((turn) =>
        turn.blocks.flatMap((block) =>
          block.type === 'activity' ? block.calls.map((item) => item.itemId) : []
        )
      )
    ).toEqual([['c1'], ['c2']])
  })

  it('hides a spawn call only in the turn whose task row names it', () => {
    const turns = projectChatTurns(
      [
        user('u1'),
        call('c1', 'call_0', 'completed', 'Agent'),
        row('s1', {
          kind: 'message',
          role: 'assistant',
          blocks: [
            {
              type: 'subagent',
              id: 'T1',
              label: 'T1',
              state: 'working',
              groupId: 'g1',
              run: 'call_0'
            }
          ]
        }),
        user('u2'),
        call('c2', 'call_0', 'completed', 'Read')
      ],
      options
    )
    expect(
      turns.map((turn) =>
        turn.blocks.flatMap((block) =>
          block.type === 'activity' ? block.calls.map((item) => item.itemId) : []
        )
      )
    ).toEqual([[], ['c2']])
  })

  it('hides a plan approval a plan item names and keeps other asks', () => {
    const approval = (itemId: string) =>
      row(itemId, {
        kind: 'approval',
        title: 'Plan',
        detail: null,
        options: [],
        resolution: {
          state: 'pending',
          selectedOptionId: null,
          resolvedBy: null,
          resolvedAt: null
        }
      })
    const items = [
      user('u1'),
      approval('appr-plan'),
      approval('appr-bash'),
      row('p1', {
        kind: 'plan',
        version: 1,
        status: 'waiting',
        text: 'step 1',
        approvalItemId: 'appr-plan'
      })
    ]
    const [turn] = projectChatTurns(items, options)
    expect(turn?.blocks.map((block) => block.type)).toEqual(['ask', 'plan'])
    const ask = turn?.blocks[0]
    expect(ask?.type === 'ask' && ask.item.itemId).toBe('appr-bash')
  })

  it('ends an interrupted turn with the interrupted state', () => {
    const items = [
      user('u1'),
      reply('a1', 'working on'),
      row('turn-1', {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'interrupted',
        userItemId: 'u1',
        startedAt: 1000,
        completedAt: 4000
      })
    ]
    const [turn] = projectChatTurns(items, options)
    expect(turn?.end).toEqual({ state: 'interrupted', durationMs: 3000, completedAt: 4000 })
  })

  it('maps failures and stops to their own end states and leaves a running turn open', () => {
    const turnWith = (state: 'completed' | 'running', outcome?: 'failure' | 'cancellation') =>
      projectChatTurns(
        [
          user('u1'),
          row('turn-1', {
            kind: 'turn',
            turnId: 'turn-1',
            state,
            userItemId: 'u1',
            ...(outcome ? { outcome } : {})
          })
        ],
        options
      )[0]?.end
    expect(turnWith('completed', 'failure')).toEqual({ state: 'failed' })
    expect(turnWith('completed', 'cancellation')).toEqual({ state: 'stopped' })
    expect(turnWith('running')).toBeNull()
  })

  it('carries a running turn record on a turn that a later message has made non-latest', () => {
    const turns = projectChatTurns(
      [
        user('u1'),
        reply('a1', 'working', 'running'),
        row('turn-1', { kind: 'turn', turnId: 'turn-1', state: 'running', userItemId: 'u1' }),
        user('u2')
      ],
      options
    )
    expect(turns.map((turn) => [turn.end, turn.recordRunning])).toEqual([
      [null, true],
      [null, false]
    ])
  })

  describe('reasoning', () => {
    const thought = (
      itemId: string,
      text: string,
      extra: { state?: 'running' | 'completed'; completedAt?: number } = {},
      observedAt = 5000
    ) =>
      row(
        itemId,
        { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text }], ...extra },
        { observedAt }
      )

    it('projects a completed reasoning row with its duration', () => {
      const [turn] = projectChatTurns(
        [
          user('u1'),
          thought('r1', 'Checking the timer', { state: 'completed', completedAt: 13_000 }, 5000),
          reply('a1', 'Done.')
        ],
        options
      )
      expect(turn?.blocks).toEqual([
        {
          type: 'reasoning',
          itemId: 'r1',
          text: 'Checking the timer',
          streaming: false,
          durationMs: 8000,
          observedAt: 5000,
          completedAt: 13_000
        },
        {
          type: 'prose',
          itemId: 'a1',
          part: 0,
          text: 'Done.',
          streaming: false,
          observedAt: expect.any(Number)
        }
      ])
    })

    it('draws each text block of a reply as its own bubble, streaming only the last', () => {
      const [turn] = projectChatTurns(
        [
          user('u1'),
          row('a1', {
            kind: 'message',
            role: 'assistant',
            state: 'running',
            blocks: [
              { type: 'text', text: 'Reading the parser.' },
              { type: 'text', text: '  ' },
              { type: 'text', text: 'The bug is in the offset.' }
            ]
          })
        ],
        options
      )
      expect(turn?.blocks).toEqual([
        {
          type: 'prose',
          itemId: 'a1',
          part: 0,
          text: 'Reading the parser.',
          streaming: false,
          observedAt: expect.any(Number)
        },
        {
          type: 'prose',
          itemId: 'a1',
          part: 2,
          text: 'The bug is in the offset.',
          streaming: true,
          observedAt: expect.any(Number)
        }
      ])
    })

    it('keeps a streaming reasoning row without a duration and drops a blank settled one', () => {
      const [turn] = projectChatTurns(
        [
          user('u1'),
          thought('r1', '   ', { state: 'completed', completedAt: 6000 }),
          thought('r2', '', { state: 'running' }),
          thought('r3', 'Comparing runners', { state: 'running' })
        ],
        options
      )
      expect(turn?.blocks).toEqual([
        {
          type: 'reasoning',
          itemId: 'r2',
          text: '',
          streaming: true,
          observedAt: expect.any(Number)
        },
        {
          type: 'reasoning',
          itemId: 'r3',
          text: 'Comparing runners',
          streaming: true,
          observedAt: expect.any(Number)
        }
      ])
    })

    it('leaves out reasoning a subagent produced', () => {
      const [turn] = projectChatTurns(
        [
          user('u1'),
          row(
            'r1',
            { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text: 'inner' }] },
            { agentId: 'sub-1' }
          ),
          reply('a1', 'Done.')
        ],
        options
      )
      expect(turn?.blocks.map((block) => block.type)).toEqual(['prose'])
    })
  })

  describe('startedAt', () => {
    const settled = (extra: { startedAt?: number; requestedAt?: number }) =>
      projectChatTurns(
        [
          user('u1'),
          row('turn-1', {
            kind: 'turn',
            turnId: 'turn-1',
            state: 'completed',
            userItemId: 'u1',
            ...extra
          })
        ],
        options
      )[0]

    it('prefers the record start, then the request, then the first row', () => {
      expect(settled({ startedAt: 2000, requestedAt: 1500 })?.startedAt).toBe(2000)
      expect(settled({ requestedAt: 1500 })?.startedAt).toBe(1500)
      const fromFirstRow = settled({})
      expect(fromFirstRow?.startedAt).toBe(fromFirstRow?.at)
    })

    it('falls back to the first row while the turn has no record yet', () => {
      const [turn] = projectChatTurns([user('u1'), reply('a1', 'hi', 'running')], options)
      expect(turn?.startedAt).toBe(turn?.at)
    })
  })

  it('puts items before the first user message in a turn without a user', () => {
    const items = [reply('a0', 'resumed chat note'), user('u1'), reply('a1', 'hello')]
    const turns = projectChatTurns(items, options)
    expect(turns).toHaveLength(2)
    expect(turns[0]?.user).toBeNull()
    expect(turns[0]?.blocks.map((block) => block.type)).toEqual(['prose'])
    expect(turns[1]?.user?.itemId).toBe('u1')
  })

  it('keeps the newest revision of a visual once', () => {
    const visual = (itemId: string, revision: number, version: number, title: string) =>
      row(
        itemId,
        {
          kind: 'visual',
          viewId: 'view-1',
          version,
          title,
          placement: 'pane',
          spec: { head: '{}', byteLength: 2, digest: 'x', truncated: false }
        },
        { revision }
      )
    const items = [
      user('u1'),
      visual('v-new', 2, 2, 'Second'),
      reply('a1', 'look'),
      visual('v-old', 1, 1, 'First')
    ]
    const [turn] = projectChatTurns(items, options)
    const visuals = turn?.blocks.filter((block) => block.type === 'visual') ?? []
    expect(visuals).toHaveLength(1)
    const only = visuals[0]
    expect(
      only?.type === 'visual' && only.item.body.kind === 'visual' && only.item.body.title
    ).toBe('Second')
  })

  it('gathers the subagents and background tasks a turn started into one card', () => {
    const spawn = (itemId: string, id: string) =>
      row(itemId, {
        kind: 'message',
        role: 'assistant',
        blocks: [
          { type: 'text', text: `Kicked off subagent ${id}` },
          { type: 'subagent', id, label: id, state: 'working', groupId: 'g1' }
        ]
      })
    const task = row('bg', {
      kind: 'message',
      role: 'system',
      blocks: [
        { type: 'text', text: 'Started background command "sleep"' },
        {
          type: 'background-task',
          taskId: 't1',
          kind: 'command',
          label: 'sleep',
          state: 'working',
          parentToolUseId: 'call-sleep'
        }
      ]
    })
    const [turn] = projectChatTurns(
      [
        user('u1'),
        spawn('s1', 'agent-a'),
        call('c1', 'call-sleep', 'completed', 'Bash'),
        task,
        spawn('s2', 'agent-b')
      ],
      options
    )
    expect(turn?.blocks).toHaveLength(1)
    const [card] = turn?.blocks ?? []
    expect(card?.type === 'agents' && card.agentIds).toEqual(['agent-a', 'agent-b'])
    expect(card?.type === 'agents' && card.tasks.map((task) => [task.id, task.kind])).toEqual([
      ['agent-a', 'agent'],
      ['t1', 'task'],
      ['agent-b', 'agent']
    ])
  })

  it("draws a subagent's spawn call only as its card row, joined by the run its row names", () => {
    const spawn = (itemId: string, id: string, run: string) =>
      row(itemId, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'subagent', id, label: id, state: 'working', groupId: 'g1', run }]
      })
    const [turn] = projectChatTurns(
      [
        user('u1'),
        call('c1', 'toolu_t1', 'completed', 'Agent'),
        spawn('s1', 'T1', 'toolu_t1'),
        call('c2', 'toolu_t2', 'completed', 'Agent'),
        spawn('s2', 'T2', 'toolu_t2'),
        call('c3', 'toolu_read', 'completed', 'Read')
      ],
      options
    )
    expect(turn?.blocks.map((block) => block.type)).toEqual(['agents', 'activity'])
    const activity = turn?.blocks[1]
    expect(
      activity?.type === 'activity' &&
        activity.calls.map((item) => item.body.kind === 'tool-call' && item.body.callId)
    ).toEqual(['toolu_read'])
  })

  it('keeps a task on the card where it started when a later turn reports it again', () => {
    const report = (itemId: string, state: 'working' | 'completed') =>
      row(itemId, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'subagent', id: 'T1', label: 'contracts', state, groupId: 'g1' }]
      })
    const turns = projectChatTurns(
      [user('u1'), report('s1', 'working'), user('u2'), report('s2', 'completed')],
      options
    )
    expect(turns.map((turn) => turn.blocks.map((block) => block.type))).toEqual([['agents'], []])
    const [card] = turns[0]?.blocks ?? []
    expect(card?.type === 'agents' && card.tasks.map((task) => task.state)).toEqual([
      'working',
      'done'
    ])
  })

  it('draws an asked question once, as its receipt, never also as its AskUserQuestion call', () => {
    const ask = (itemId: string, callId: string) =>
      row(itemId, {
        kind: 'tool-call',
        name: 'AskUserQuestion',
        input: {
          questions: [
            {
              question: 'Tea or coffee?',
              header: 'Drink',
              multiSelect: false,
              options: [{ label: 'Tea' }, { label: 'Coffee' }]
            }
          ]
        },
        callId,
        state: 'completed'
      })
    const asked = row('q1', {
      kind: 'question',
      question: 'Tea or coffee?',
      options: [
        { id: 'tea', label: 'Tea' },
        { id: 'coffee', label: 'Coffee' }
      ],
      resolution: { state: 'resolved', selectedOptionId: 'coffee', resolvedBy: null, resolvedAt: 9 }
    })
    const [turn] = projectChatTurns(
      [
        user('u1'),
        call('c1', 'read-1', 'completed'),
        ask('c2', 'ask-1'),
        asked,
        ask('c3', 'ask-2')
      ],
      options
    )
    expect(
      turn?.blocks.map((block) =>
        block.type === 'activity'
          ? `activity:${block.calls.map((one) => one.itemId).join(',')}`
          : block.type
      )
    ).toEqual(['activity:c1', 'ask', 'activity:c3'])
  })

  it('ignores rows a subagent produced apart from the roster', () => {
    const items = [
      user('u1'),
      row(
        'child',
        {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'child text' }]
        },
        { agentId: 'agent-a' }
      ),
      reply('a1', 'parent text')
    ]
    const [turn] = projectChatTurns(items, options)
    expect(turn?.blocks).toHaveLength(1)
    expect(turn?.blocks[0]?.type === 'prose' && turn.blocks[0].text).toBe('parent text')
  })

  it('draws one block per brainstorm step, at its newest revision where it first appeared', () => {
    const step = {
      kind: 'brainstorm-step' as const,
      brainstormId: '11111111-1111-4111-8111-111111111111',
      stepId: '0001',
      step: {
        v: 1 as const,
        kind: 'done' as const,
        stage: 'hand-off' as const,
        title: 'Done',
        message_md: 'ok'
      },
      state: 'open' as const
    }
    const turns = projectChatTurns(
      [
        user('u1'),
        row('step-1', step),
        reply('a1', 'Posted a step.'),
        row('step-1', { ...step, state: 'answered' }, { revision: 2 })
      ],
      options
    )
    expect(turns[0]?.blocks.map((block) => block.type)).toEqual(['brainstorm-step', 'prose'])
    const first = turns[0]?.blocks[0]
    expect(first?.type === 'brainstorm-step' ? first.item.body.state : null).toBe('answered')
  })
})

describe('projectChatTurns across a harness switch', () => {
  beforeEach(() => {
    sequence = 0
  })

  const switched = (
    itemId: string,
    fromAgent: string,
    toAgent: string,
    segments: [string, string],
    extra: Partial<AgentJournalRenderItem> = {}
  ) =>
    row(
      itemId,
      {
        kind: 'switch',
        fromAgent,
        toAgent,
        fromSegmentId: segments[0],
        toSegmentId: segments[1],
        resumed: false,
        permission: null,
        handoff: { state: 'pending' },
        origin: 'switch'
      },
      extra
    )

  it('draws the switch as a block in the turn it follows', () => {
    const items = [
      user('u1'),
      reply('a1', 'done'),
      switched('sw1', 'claude', 'codex', ['seg-1', 'seg-2']),
      user('u2'),
      reply('a2', 'on it')
    ]
    const turns = projectChatTurns(items, { sessionAgent: 'codex' })
    expect(turns.map((turn) => turn.blocks.map((block) => block.type))).toEqual([
      ['prose', 'switch'],
      ['prose']
    ])
  })

  it('attributes turns before the first switch to the harness it left, and later ones to the harness it entered', () => {
    const items = [
      user('u1'),
      reply('a1', 'claude says'),
      switched('sw1', 'claude', 'codex', ['seg-1', 'seg-2']),
      user('u2'),
      reply('a2', 'codex says')
    ]
    const turns = projectChatTurns(items, { sessionAgent: 'codex' })
    expect(turns.map((turn) => turn.agent)).toEqual(['claude', 'codex'])
    expect(turns.map((turn) => turn.beforeSwitch)).toEqual([true, false])
    expect(turns.map((turn) => turn.switched)).toEqual([true, true])
  })

  it('names the session agent for every turn when nothing was switched', () => {
    const turns = projectChatTurns([user('u1'), reply('a1', 'hi'), user('u2')], options)
    expect(turns.map((turn) => [turn.agent, turn.beforeSwitch, turn.switched])).toEqual([
      ['claude', false, false],
      ['claude', false, false]
    ])
  })

  it('marks every turn of an earlier segment after a switch back', () => {
    const items = [
      user('u1'),
      switched('sw1', 'claude', 'codex', ['seg-1', 'seg-2']),
      user('u2'),
      switched('sw2', 'codex', 'claude', ['seg-2', 'seg-3']),
      user('u3')
    ]
    const turns = projectChatTurns(items, { sessionAgent: 'claude' })
    expect(turns.map((turn) => [turn.agent, turn.beforeSwitch])).toEqual([
      ['claude', true],
      ['codex', true],
      ['claude', false]
    ])
  })

  it('counts the turns after each turn', () => {
    const turns = projectChatTurns([user('u1'), user('u2'), user('u3')], options)
    expect(turns.map((turn) => turn.laterTurns)).toEqual([2, 1, 0])
  })

  it('draws a switch revised in place once, at the place it first appeared', () => {
    const sent = {
      state: 'sent' as const,
      kind: 'full' as const,
      text: { head: 'handoff', byteLength: 7, digest: 'x', truncated: false },
      turnsIncluded: 1,
      turnsTotal: 1,
      tokens: 10,
      transcriptPath: null
    }
    const items = [
      user('u1'),
      switched('sw1', 'claude', 'codex', ['seg-1', 'seg-2']),
      user('u2'),
      row(
        'sw1',
        {
          kind: 'switch',
          fromAgent: 'claude',
          toAgent: 'codex',
          fromSegmentId: 'seg-1',
          toSegmentId: 'seg-2',
          resumed: false,
          permission: null,
          handoff: sent,
          origin: 'switch'
        },
        { revision: 2 }
      )
    ]
    const turns = projectChatTurns(items, { sessionAgent: 'codex' })
    const blocks = turns.flatMap((turn) => turn.blocks).filter((block) => block.type === 'switch')
    expect(blocks).toHaveLength(1)
    const [block] = blocks
    expect(
      block?.type === 'switch' && block.item.body.kind === 'switch' && block.item.body.handoff.state
    ).toBe('sent')
    expect(turns.map((turn) => turn.agent)).toEqual(['claude', 'codex'])
  })

  it('leaves a switch a subagent row carries out of the transcript', () => {
    const items = [
      user('u1'),
      switched('sw1', 'claude', 'codex', ['seg-1', 'seg-2'], { agentId: 'agent-a' })
    ]
    const [turn] = projectChatTurns(items, options)
    expect(turn?.blocks).toEqual([])
  })
})

function patch() {
  return { head: '@@ -1 +1 @@', byteLength: 11, digest: 'x', truncated: false }
}

describe('projectChatTurns with skill uses', () => {
  beforeEach(() => {
    sequence = 0
  })

  const skillUse = (itemId: string, origin: 'picked' | 'agent') =>
    row(itemId, {
      kind: 'skill-use',
      name: 'pdf',
      path: '/skills/pdf/SKILL.md',
      source: { kind: 'personal', label: 'Personal' },
      origin
    })

  it('draws a used skill in the turn it ran in, between the owner’s message and the work', () => {
    const turns = projectChatTurns(
      [user('u1'), skillUse('s1', 'picked'), reply('a1', 'merging'), user('u2'), reply('a2', 'ok')],
      options
    )
    expect(turns.map((turn) => turn.blocks.map((block) => block.type))).toEqual([
      ['skill-use', 'prose'],
      ['prose']
    ])
  })

  it('draws a skill the agent chose in the same way', () => {
    const [turn] = projectChatTurns(
      [user('u1'), reply('a1', 'on it'), skillUse('s1', 'agent')],
      options
    )
    expect(turn?.blocks.at(-1)).toMatchObject({ type: 'skill-use', item: { itemId: 's1' } })
  })
})

describe('projectChatTurns with pings', () => {
  beforeEach(() => {
    sequence = 0
  })

  const peer = { handle: 'neon', sessionId: 's2', terminalHandle: null, agent: 'codex', name: null }
  const mention = (
    itemId: string,
    direction: 'outgoing' | 'incoming',
    extra: { revision?: number; delivery?: 'accepted' | 'pending' | 'queued' } = {}
  ) =>
    row(
      itemId,
      {
        kind: 'mention',
        direction,
        pingId: 'ping_abcdefgh',
        origin: 'user',
        peer,
        text: direction === 'outgoing' ? 'check the failing test' : 'it passes now',
        hop: direction === 'outgoing' ? 0 : 1,
        ...(extra.delivery ? { delivery: extra.delivery } : {})
      },
      extra.revision === undefined ? {} : { revision: extra.revision }
    )

  it('draws a user ping and its reply as blocks of the open turn without opening one', () => {
    const turns = projectChatTurns(
      [user('u1'), reply('a1', 'Done.'), mention('m1', 'outgoing'), mention('m2', 'incoming')],
      options
    )

    expect(turns).toHaveLength(1)
    expect(turns[0]?.blocks.map((block) => block.type)).toEqual(['prose', 'mention', 'mention'])
  })

  it('keeps a ping revised with its delivery once, where it first appeared', () => {
    const turns = projectChatTurns(
      [
        user('u1'),
        mention('m1', 'outgoing', { delivery: 'pending' }),
        reply('a1', 'Done.'),
        mention('m1', 'outgoing', { revision: 2, delivery: 'accepted' })
      ],
      options
    )

    const blocks = turns[0]?.blocks ?? []
    expect(blocks.map((block) => block.type)).toEqual(['mention', 'prose'])
    expect(blocks[0]).toMatchObject({ item: { body: { delivery: 'accepted' } } })
  })

  it('opens a turn for a ping another chat sent, keeping its sender on the user row', () => {
    const ping = row('p1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: '[Quirky ping from @alpha (claude chat)]\n\nhi' }],
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'ping',
          pingId: 'ping_abcdefgh',
          replyTo: null,
          hop: 1,
          origin: 'agent',
          handle: 'alpha'
        }
      }
    })
    const turns = projectChatTurns([ping, reply('a1', 'On it.')], options)

    expect(turns).toHaveLength(1)
    expect(turns[0]?.user?.itemId).toBe('p1')
  })
})

describe('projectChatTurns with consults', () => {
  beforeEach(() => {
    sequence = 0
  })

  const peer = {
    name: 'fable',
    agent: 'claude',
    model: 'claude-fable-5-2',
    effort: 'high',
    color: 'peer-3',
    harnessVersion: '3.1.0'
  } as const

  const card = (
    itemId: string,
    fields: {
      consultId?: string
      state: 'running' | 'replied' | 'failed' | 'incomplete'
      askedBy?: 'lead' | 'owner'
      reply?: string | null
      name?: string
      finishedAt?: number | null
    },
    extra: Partial<AgentJournalRenderItem> = {}
  ) =>
    row(
      itemId,
      {
        kind: 'peer-card',
        consultId: fields.consultId ?? 'c-1',
        peerSessionId: `peer-${fields.name ?? 'fable'}`,
        peer: { ...peer, name: fields.name ?? 'fable' },
        askedBy: fields.askedBy ?? 'lead',
        brief: 'Is the flag safe?',
        debate: null,
        state: fields.state,
        activity: null,
        reply: fields.reply ?? null,
        failure:
          fields.state === 'failed'
            ? { reason: 'crashed', detail: 'exit 1', resetsAt: null }
            : null,
        usage: null,
        modelChangedFrom: null,
        startedAt: 1,
        finishedAt: fields.finishedAt ?? null
      },
      extra
    )

  const round = (itemId: string, roundNumber: number, state: 'running' | 'finished') =>
    row(itemId, {
      kind: 'debate-round',
      debateId: 'd-1',
      peerName: 'neon',
      topic: 'per-worktree cache?',
      round: roundNumber,
      rounds: 3,
      state,
      summaryItemId: null,
      decision: { state: 'available', decisionId: null, reason: null }
    })

  const openPoint = (state: 'open' | 'dismissed', extra: Partial<AgentJournalRenderItem> = {}) =>
    row(
      'op-1',
      {
        kind: 'open-point',
        openPointId: 'op-1',
        peerName: 'neon',
        text: 'the renew holds the lock throughout',
        source: 'lead',
        sourceItemId: null,
        state,
        resolvedAt: null,
        deliveredToLead: false
      },
      extra
    )

  it('revises a peer card in place where it first appeared', () => {
    const items = [
      user('u1'),
      card('pc-1', { state: 'running' }),
      reply('a1', 'Waiting on fable.'),
      card('pc-1', { state: 'replied', reply: 'Not safe.' }, { revision: 2 })
    ]
    const [turn] = projectChatTurns(items, options)
    expect(turn?.blocks.map((block) => block.type)).toEqual(['peer-card', 'prose'])
    const block = turn?.blocks[0]
    expect(block?.type === 'peer-card' && block.item.body.state).toBe('replied')
  })

  it('stacks a fan-out’s cards in finish order, running ones after in start order', () => {
    const items = [
      user('u1', '@@sol @@neon @@fable @@ash compare'),
      card('pc-sol', { state: 'running', name: 'sol' }),
      card('pc-neon', { state: 'running', name: 'neon' }),
      reply('a1', 'Waiting on four peers.'),
      card('pc-fable', { state: 'running', name: 'fable' }),
      card('pc-ash', { state: 'running', name: 'ash' }),
      card('pc-fable', { state: 'replied', name: 'fable', finishedAt: 50 }, { revision: 2 }),
      card('pc-sol', { state: 'failed', name: 'sol', finishedAt: 70 }, { revision: 2 }),
      card('pc-other', { consultId: 'c-2', state: 'replied', name: 'neon', finishedAt: 10 })
    ]
    const [turn] = projectChatTurns(items, options)
    expect(
      turn?.blocks.map((block) => (block.type === 'peer-card' ? block.item.itemId : block.type))
    ).toEqual(['pc-fable', 'pc-sol', 'prose', 'pc-neon', 'pc-ash', 'pc-other'])
  })

  it('offers Continue to lead on the card that finished last, wherever its peer started', () => {
    const items = [
      user('u1', '@@neon @@fable is this safe?'),
      card('pc-1', { askedBy: 'owner', state: 'failed', name: 'neon', finishedAt: 90 }),
      card('pc-2', { askedBy: 'owner', state: 'replied', reply: 'Safe.', finishedAt: 40 })
    ]
    const turn = projectChatTurns(items, options).at(-1)
    expect(
      turn?.blocks.map((block) =>
        block.type === 'peer-card' ? [block.item.itemId, block.continueToLead] : null
      )
    ).toEqual([
      ['pc-2', false],
      ['pc-1', true]
    ])
  })

  it('offers Continue to lead only on the last card of an owner consult a failed peer paused', () => {
    const items = [
      user('u1', '@@neon @@fable is this safe?'),
      card('pc-1', { askedBy: 'owner', state: 'replied', reply: 'Safe.', name: 'neon' }),
      card('pc-2', { askedBy: 'owner', state: 'failed' })
    ]
    const turn = projectChatTurns(items, options).at(-1)
    expect(
      turn?.blocks.map((block) => (block.type === 'peer-card' ? block.continueToLead : null))
    ).toEqual([false, true])
  })

  it('stops offering Continue to lead once the lead takes its turn, or while a peer still runs', () => {
    const resumed = projectChatTurns(
      [
        user('u1'),
        card('pc-1', { askedBy: 'owner', state: 'failed' }),
        row('turn-2', { kind: 'turn', turnId: 'turn-2', state: 'running' })
      ],
      options
    )
    const running = projectChatTurns(
      [
        user('u1'),
        card('pc-1', { askedBy: 'owner', state: 'failed' }),
        card('pc-2', { askedBy: 'owner', state: 'running', name: 'neon' })
      ],
      options
    )
    for (const turn of [resumed.at(-1), running.at(-1)]) {
      expect(turn?.blocks.some((block) => block.type === 'peer-card' && block.continueToLead)).toBe(
        false
      )
    }
  })

  it('opens a turn at an owner’s @@ cards that their late-journaled words then join', () => {
    const items = [
      user('u1'),
      reply('a1', 'Plan ready.'),
      card('pc-1', { askedBy: 'owner', state: 'running', name: 'neon' }),
      card('pc-2', { askedBy: 'owner', state: 'running' }),
      card('pc-1', { askedBy: 'owner', state: 'replied', name: 'neon' }, { revision: 2 }),
      card('pc-2', { askedBy: 'owner', state: 'replied' }, { revision: 2 }),
      user('u2', 'Is the flag safe?'),
      reply('a2', 'Both agree.')
    ]
    const turns = projectChatTurns(items, options)
    expect(turns.map((turn) => turn.user?.itemId ?? null)).toEqual(['u1', 'u2'])
    expect(turns[0]?.blocks.map((block) => block.type)).toEqual(['prose'])
    expect(turns[1]?.blocks.map((block) => block.type)).toEqual(['peer-card', 'peer-card', 'prose'])
  })

  it('leaves an owner’s message that does not match the waiting cards in a turn of its own', () => {
    const items = [
      card('pc-1', { askedBy: 'owner', state: 'running' }),
      user('u2', 'something else'),
      reply('a2', 'Sure.')
    ]
    const turns = projectChatTurns(items, options)
    expect(turns.map((turn) => turn.user?.itemId ?? null)).toEqual([null, 'u2'])
    expect(turns[1]?.blocks.map((block) => block.type)).toEqual(['prose'])
  })

  it('never offers Continue to lead on a consult the lead started', () => {
    const [turn] = projectChatTurns([user('u1'), card('pc-1', { state: 'failed' })], options)
    const block = turn?.blocks[0]
    expect(block?.type === 'peer-card' && block.continueToLead).toBe(false)
  })

  it('puts a debate’s controls on its newest round only', () => {
    const items = [
      user('u1'),
      round('r-1', 1, 'running'),
      reply('a1', 'Round one.'),
      round('r-2', 2, 'running')
    ]
    const [turn] = projectChatTurns(items, options)
    expect(
      turn?.blocks.flatMap((block) => (block.type === 'debate-round' ? [block.latest] : []))
    ).toEqual([false, true])
  })

  it('lays an open Open marker out as waiting on the owner, and a resolved one as a card', () => {
    const [open] = projectChatTurns([user('u1'), openPoint('open')], options)
    const [dismissed] = projectChatTurns(
      [user('u1'), openPoint('open'), openPoint('dismissed', { revision: 2 })],
      options
    )
    expect(open?.blocks.map(chatBlockRowKind)).toEqual([{ kind: 'pending-ask' }])
    expect(dismissed?.blocks.map(chatBlockRowKind)).toEqual([{ kind: 'card' }])
  })
})

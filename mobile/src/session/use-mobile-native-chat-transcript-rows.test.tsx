import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatSettledTurns } from '../../../src/shared/native-chat-turn-status'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'
import { Harness, Result, userMessage } from './use-mobile-native-chat-turn-disclosure.test-fixture'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import { foldMobileNativeChatMessages } from './mobile-native-chat-render-data'
import type { MobileFoldedTestResults } from './mobile-native-chat-test-result-rows'

function PromptHarness({
  messages,
  isWorking = true,
  promptPending = false
}: {
  messages: readonly NativeChatMessage[]
  isWorking?: boolean
  promptPending?: boolean
}): React.JSX.Element {
  const disclosure = useMobileNativeChatTurnDisclosure({
    messages,
    enabled: true,
    isWorking,
    promptPending,
    scopeKey: 'host\0worktree\0tab-a'
  })
  return createElement(Result, { disclosure })
}

function toolRow(id: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'tool-call', name: 'Bash', input: { command: id }, state: 'completed' }],
    timestamp: null,
    source: 'transcript'
  }
}

function thought(id: string): NativeChatMessage {
  return {
    id,
    role: 'reasoning',
    state: 'completed',
    blocks: [{ type: 'text', text: 'Considering the next step.' }],
    timestamp: null,
    source: 'transcript'
  }
}

function answer(id: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text: 'Done.' }],
    timestamp: null,
    source: 'transcript'
  }
}

describe('how the structured lane draws its rows, as desktop does', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  function rows(messages: NativeChatMessage[], isWorking: boolean) {
    act(() => {
      renderer = create(createElement(Harness, { messages, enabled: true, isWorking }))
    })
    const { disclosure } = renderer!.root.findByType(Result).props
    return {
      disclosure,
      resolved: messages.map((message, index) => disclosure.resolveRow(index, message))
    }
  }

  it('draws tool rows and the thoughts between them as one run at its first row', () => {
    const messages = [userMessage('u1'), toolRow('a1'), thought('r1'), toolRow('a2'), answer('a3')]
    const { resolved } = rows(messages, true)
    expect(resolved[1]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual([
      'a1',
      'r1',
      'a2'
    ])
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([
      false,
      false,
      true,
      true,
      false
    ])
  })

  function settledRows(messages: NativeChatMessage[], settledTurns: NativeChatSettledTurns) {
    act(() => {
      renderer = create(
        createElement(Harness, { messages, enabled: true, isWorking: false, settledTurns })
      )
    })
    // Each read takes the latest render's resolver: a toggle re-renders the hook.
    const current = () => renderer!.root.findByType(Result).props.disclosure
    return {
      disclosure: current(),
      read: () => messages.map((message, index) => current().resolveRow(index, message))
    }
  }

  it('never folds a settled turn: every prose and work row of an earlier turn draws', () => {
    const messages = [
      userMessage('u1'),
      toolRow('a1'),
      answer('a2'),
      userMessage('u2'),
      toolRow('a3'),
      answer('a4')
    ]
    const { read } = settledRows(
      messages,
      new Map([
        ['u1', { startedAt: 0, workedSeconds: 3 }],
        ['u2', { startedAt: 0, workedSeconds: 2 }]
      ])
    )
    const settled = read()
    expect(settled.map((row) => row.joinsWorkRun === true)).toEqual(messages.map(() => false))
    expect(settled[1]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual(['a1'])
  })

  it('heads a run with the row whose words precede its calls, and runs a lone thought alone', () => {
    const lead: NativeChatMessage = {
      id: 'a1',
      role: 'assistant',
      blocks: [
        { type: 'text', text: 'Reading the parser.' },
        { type: 'tool-call', name: 'Bash', input: { command: 'ls' }, state: 'completed' }
      ],
      timestamp: null,
      source: 'transcript'
    }
    const messages = [userMessage('u1'), thought('r1'), lead, toolRow('a2'), answer('a3')]
    const { resolved } = rows(messages, false)
    // the lead's words end the thought's run, which keeps its own head and disclosure
    expect(resolved[1]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual(['r1'])
    expect(resolved[2]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual([
      'a1',
      'a2'
    ])
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([
      false,
      false,
      false,
      true,
      false
    ])
  })

  it('stamps the first turn and a 40-minute pause, never a 9-minute one (SC-3)', () => {
    const at = (minute: number) => Date.UTC(2026, 11, 1, 15, minute)
    const messages = [
      userMessage('u1'),
      answer('a1'),
      userMessage('u2'),
      answer('a2'),
      userMessage('u3'),
      answer('a3')
    ]
    const { read } = settledRows(
      messages,
      new Map([
        ['u1', { startedAt: at(31), workedSeconds: 3 }],
        ['u2', { startedAt: at(40), workedSeconds: 3 }],
        ['u3', { startedAt: at(80), workedSeconds: 3 }]
      ])
    )
    const resolved = read()
    expect(resolved.map((row) => row.stampAt)).toEqual([
      at(31),
      undefined,
      undefined,
      undefined,
      at(80),
      undefined
    ])
    expect(resolved[0]?.stampShowsDate).toBe(true)
  })

  it('closes each turn with a footer on its last drawn row, copying the answer', () => {
    const messages = [userMessage('u1'), toolRow('a1'), answer('a2')]
    const { read } = settledRows(messages, new Map([['u1', { startedAt: 0, workedSeconds: 3 }]]))
    const resolved = read()
    expect(resolved.map((row) => row.turnEnding)).toEqual([undefined, undefined, 'answer'])
    expect(resolved[2]).toMatchObject({
      turnCopyText: 'Done.',
      turnStatus: { workedSeconds: 3 }
    })
  })

  it.each([
    ['has no reply', [toolRow('a1')], undefined, 'no-reply'],
    ['was stopped', [toolRow('a1'), answer('a2')], 'cancellation', 'stopped'],
    ['failed', [toolRow('a1'), answer('a2')], 'failure', 'failed']
  ] as const)('ends a turn that %s on its last row', (_name, work, verdict, ending) => {
    const messages = [userMessage('u1'), ...work, userMessage('u2'), answer('a9')]
    const { read } = settledRows(
      messages,
      new Map([
        ['u1', { startedAt: 0, workedSeconds: 3, ...(verdict ? { verdict } : {}) }],
        ['u2', { startedAt: 0, workedSeconds: 2 }]
      ])
    )
    const resolved = read()
    expect(resolved[work.length]?.turnEnding).toBe(ending)
  })

  it.each([
    ['a prompt is pending', true, 'waiting'],
    ['no prompt is pending', false, 'running']
  ] as const)('ends the running latest turn as %s', (_name, promptPending, ending) => {
    act(() => {
      renderer = create(
        createElement(PromptHarness, {
          messages: [userMessage('u1'), toolRow('a1')],
          promptPending
        })
      )
    })
    const { disclosure } = renderer!.root.findByType(Result).props
    expect(disclosure.liveFooter?.ending).toBe(ending)
  })

  function openPoint(revisions: readonly ('open' | 'dismissed')[]): AgentJournalRenderItem[] {
    return revisions.map((state, index) => ({
      itemId: 'point-1',
      revision: index + 1,
      sequence: index + 10,
      observedAt: 1,
      body: {
        kind: 'open-point',
        openPointId: 'p1',
        peerName: 'neon',
        text: 'the renew holds the lock throughout',
        source: 'lead',
        sourceItemId: null,
        state,
        resolvedAt: null,
        deliveredToLead: false
      }
    }))
  }

  // the projection draws a consult item as a system row carrying the item's id
  const marker: NativeChatMessage = {
    id: 'point-1',
    role: 'system',
    blocks: [{ type: 'text', text: 'Open: the renew holds the lock throughout' }],
    timestamp: null,
    source: 'transcript'
  }

  it.each([
    ['still open', 'waiting', ['open'] as const],
    ['dismissed since', 'running', ['open', 'dismissed'] as const]
  ])('an Open marker %s leaves its running turn %s, as on desktop', (_name, ending, states) => {
    act(() => {
      renderer = create(
        createElement(Harness, {
          messages: [userMessage('u1'), toolRow('a1'), marker],
          enabled: true,
          turnJournal: { items: openPoint(states), submissions: [] }
        })
      )
    })
    const { disclosure } = renderer!.root.findByType(Result).props
    expect(disclosure.liveFooter?.ending).toBe(ending)
  })
})

describe('work run steps on the phone, as desktop plans them', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  function StepHarness({
    messages,
    receipts,
    skillUseIds,
    foldedTestResults
  }: {
    messages: readonly NativeChatMessage[]
    receipts?: ReadonlyMap<string, NativeChatResolvedPrompt>
    skillUseIds?: ReadonlySet<string>
    foldedTestResults?: MobileFoldedTestResults
  }): React.JSX.Element {
    const disclosure = useMobileNativeChatTurnDisclosure({
      messages,
      enabled: true,
      isWorking: false,
      scopeKey: 'host\0worktree\0tab-a',
      ...(receipts ? { receipts } : {}),
      ...(skillUseIds ? { skillUseIds } : {}),
      ...(foldedTestResults ? { foldedTestResults } : {})
    })
    return createElement(Result, { disclosure })
  }

  function resolve(props: Parameters<typeof StepHarness>[0]) {
    act(() => {
      renderer = create(createElement(StepHarness, props))
    })
    const disclosure: ReturnType<typeof useMobileNativeChatTurnDisclosure> =
      renderer!.root.findByType(Result).props.disclosure
    return props.messages.map((message, index) => disclosure.resolveRow(index, message))
  }

  const systemRow = (id: string): NativeChatMessage => ({
    id,
    role: 'system',
    blocks: [{ type: 'text', text: id }],
    timestamp: null,
    source: 'transcript'
  })

  it('keys a folded call by the journal item it came from, not the row that absorbed it', () => {
    const lead: NativeChatMessage = {
      id: 'a1',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Checking.' }],
      timestamp: 1_000,
      source: 'transcript'
    }
    const call: NativeChatMessage = { ...toolRow('call-item'), timestamp: 2_000 }
    const folded = foldMobileNativeChatMessages([userMessage('u1'), lead, call], 'claude')
    const resolved = resolve({ messages: folded })
    const plan = resolved.find((row) => row.workRunPlan)?.workRunPlan
    expect(plan?.stepKeys).toHaveLength(1)
    expect(JSON.parse(plan!.stepKeys[0]!)).toEqual(expect.arrayContaining(['call-item']))
    expect(plan?.steps[0]).toMatchObject({ kind: 'tool', observedAt: 2_000 })
  })

  it('keeps an open question out of the stream and ends the run at an answered one (SC-14)', () => {
    const asked = (state: 'pending' | 'resolved'): NativeChatResolvedPrompt => ({
      kind: 'question',
      question: 'What should unified skills mean?',
      options: [{ id: 'picker', label: 'Library and picker' }],
      resolution: {
        state,
        selectedOptionId: state === 'resolved' ? 'picker' : null,
        resolvedBy: null,
        resolvedAt: state === 'resolved' ? 5_000 : null
      }
    })
    const messages = [userMessage('u1'), toolRow('c1'), systemRow('q1'), toolRow('c2')]
    const runOf = (receipt: NativeChatResolvedPrompt) =>
      resolve({ messages, receipts: new Map([['q1', receipt]]) }).map(
        (row) => row.workRun?.map((member: NativeChatMessage) => member.id) ?? null
      )
    expect(runOf(asked('pending'))).toEqual([null, ['c1', 'c2'], null, null])
    expect(runOf(asked('resolved'))).toEqual([null, ['c1'], null, ['c2']])
  })

  it("draws a subagent's answered approval in that subagent's scope, not the root run (SC-13)", () => {
    const allowed: NativeChatResolvedPrompt = {
      kind: 'approval',
      title: 'Run a command',
      detail: 'pnpm vitest run src/main/native-chat/shared-skills',
      options: [{ id: 'allow', label: 'Allow', intent: 'allow_once' }],
      resolution: {
        state: 'resolved',
        selectedOptionId: 'allow',
        resolvedBy: null,
        resolvedAt: 5_000
      }
    }
    const roster: NativeChatMessage = {
      id: 'roster',
      role: 'assistant',
      blocks: [
        { type: 'subagent', id: 'task-3', label: 'Build T3', state: 'working', groupId: 'turn-1' }
      ],
      timestamp: null,
      source: 'transcript'
    }
    const messages = [
      userMessage('u1'),
      roster,
      toolRow('c1'),
      { ...systemRow('approval-1'), agentId: 'task-3', producerKind: 'agent' as const },
      toolRow('c2')
    ]
    const resolved = resolve({ messages, receipts: new Map([['approval-1', allowed]]) })
    // the permission alone between root calls is still T3's named run, not a standalone receipt
    expect(
      resolved.map((row) => row.workRun?.map((member: NativeChatMessage) => member.id) ?? null)
    ).toEqual([null, null, ['c1'], ['approval-1'], ['c2']])
    expect(resolved[3]?.joinsWorkRun === true).toBe(false)
    expect(resolved[3]?.workRunProducer).toBe('Build T3')
    expect(resolved[3]?.workRunPlan?.steps).toEqual([
      expect.objectContaining({ kind: 'approval', decision: 'allowed', resolvedAt: 5_000 })
    ])
    expect(resolved[2]?.workRunProducer).toBeUndefined()
  })

  it('draws a skill use and an answered approval inside the run, as steps', () => {
    const approval: NativeChatResolvedPrompt = {
      kind: 'approval',
      title: 'Run a command',
      detail: null,
      options: [{ id: 'allow', label: 'Allow', intent: 'allow_once' }],
      resolution: {
        state: 'resolved',
        selectedOptionId: 'allow',
        resolvedBy: null,
        resolvedAt: 5_000
      }
    }
    const messages = [
      userMessage('u1'),
      toolRow('c1'),
      systemRow('skill-1'),
      systemRow('approval-1'),
      toolRow('c2'),
      answer('a1')
    ]
    const resolved = resolve({
      messages,
      receipts: new Map([['approval-1', approval]]),
      skillUseIds: new Set(['skill-1'])
    })
    expect(resolved[1]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual([
      'c1',
      'skill-1',
      'approval-1',
      'c2'
    ])
    expect(resolved[1]?.workRunPlan?.steps.map((step) => step.kind)).toEqual([
      'tool',
      'skill',
      'approval',
      'tool'
    ])
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([
      false,
      false,
      true,
      true,
      true,
      false
    ])
  })

  it("keeps a test command in its run and draws no second row for the call's result (SC-5)", () => {
    const messages = [
      userMessage('u1'),
      toolRow('c1'),
      systemRow('t1'),
      toolRow('c2'),
      systemRow('t2'),
      toolRow('c3'),
      answer('a1')
    ]
    const resolved = resolve({
      messages,
      foldedTestResults: { rows: new Set(['t1', 't2']), callVerdicts: new Map() }
    })
    expect(resolved[1]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual([
      'c1',
      'c2',
      'c3'
    ])
    // a folded result joins the run, so its row draws nothing of its own
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
      false
    ])
  })

  it('marks a command failed when its tests failed although it exited 0 (SC-5)', () => {
    // `pytest || true` with one failed test: the host derives a failed verdict from the counts
    const pytest: NativeChatMessage = {
      ...toolRow('c1'),
      blocks: [
        {
          type: 'tool-call',
          name: 'Bash',
          input: { command: 'pytest || true' },
          state: 'completed',
          exitCode: 0
        }
      ]
    }
    const messages = foldMobileNativeChatMessages(
      [userMessage('u1'), toolRow('c0'), pytest, systemRow('t1'), answer('a1')],
      'claude'
    )
    const resolved = resolve({
      messages,
      foldedTestResults: {
        rows: new Set(['t1']),
        callVerdicts: new Map([['c1', { state: 'failed', failed: 1 }]])
      }
    })
    const plan = resolved.find((row) => row.workRunPlan)?.workRunPlan
    expect(plan?.steps).toHaveLength(2)
    expect(plan?.steps[0]).not.toHaveProperty('testFailed')
    expect(plan?.steps[1]).toMatchObject({ exitCode: 0, testFailed: true, failedTests: 1 })
  })
})

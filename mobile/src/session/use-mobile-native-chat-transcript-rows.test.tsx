import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatBlock, NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatSettledTurns } from '../../../src/shared/native-chat-turn-status'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'
import { Harness, Result, userMessage } from './use-mobile-native-chat-turn-disclosure.test-fixture'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import { foldMobileNativeChatMessages } from './mobile-native-chat-render-data'
import { ToolRun } from './MobileNativeChatToolRun'
import { MobileNativeChatMessage } from './MobileNativeChatMessage'
import {
  useMobileNativeChatTranscriptRows,
  type MobileNativeChatRunPlan,
  type MobileNativeChatWorkRuns
} from './use-mobile-native-chat-transcript-rows'
import type { AgentJournalSkillUseItem } from '../../../src/shared/agent-session-skill-use-item'
import type { NativeChatTurnJournal } from '../../../src/shared/native-chat-turn-membership'
import type { NativeChatWorkRunStep } from '../../../src/shared/native-chat-work-run-steps'
vi.mock('react-native', async () => {
  const React = await import('react')
  const Text = ({ children, ...props }: { children?: ReactNode }): ReactNode =>
    React.createElement('Text', props, children)
  return {
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Animated: {
      Text,
      Value: class {
        setValue(): void {}
      },
      loop: (animation: unknown) => animation,
      sequence: () => ({ start: () => {} }),
      timing: () => ({ start: () => {} })
    },
    Image: 'Image',
    Platform: { OS: 'ios' },
    Pressable: 'Pressable',
    ScrollView: ({ children, ...props }: { children?: ReactNode }) =>
      React.createElement('ScrollView', props, children),
    Text,
    View: ({ children, ...props }: { children?: ReactNode }) =>
      React.createElement('View', props, children),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 400, height: 800 })
  }
})
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }))
vi.mock('lucide-react-native', () => ({
  Bot: 'Bot',
  Brain: 'Brain',
  Check: 'Check',
  ChevronRight: 'ChevronRight',
  Circle: 'Circle',
  CircleCheck: 'CircleCheck',
  CircleDot: 'CircleDot',
  Eye: 'Eye',
  FileMinus2: 'FileMinus2',
  FilePen: 'FilePen',
  FilePlus2: 'FilePlus2',
  Folder: 'Folder',
  Globe: 'Globe',
  ListChecks: 'ListChecks',
  MessageSquareMore: 'MessageSquareMore',
  Pencil: 'Pencil',
  Plug: 'Plug',
  Search: 'Search',
  ShieldCheck: 'ShieldCheck',
  ShieldOff: 'ShieldOff',
  ShieldQuestion: 'ShieldQuestion',
  ShieldX: 'ShieldX',
  Sparkles: 'Sparkles',
  SquareTerminal: 'SquareTerminal',
  Wrench: 'Wrench'
}))
vi.mock('../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
vi.mock('../components/MobileSourceCopyButton', () => ({ MobileSourceCopyButton: 'CopyButton' }))
vi.mock('../platform/external-link', () => ({ openExternalLink: vi.fn() }))
// Android: a long press opens the row's actions sheet instead of selecting text.
vi.mock('../components/inline-text-selection', () => ({ INLINE_TEXT_SELECTION: false }))
vi.mock('./MobileNativeChatMessageActionsSheet', () => ({
  MobileNativeChatMessageActionsSheet: 'MessageActionsSheet'
}))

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

  it('heads a run with the row whose words precede its calls, and a lone thought heads its own', () => {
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
    foldedTestResults?: ReadonlySet<string>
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
    const messages: NativeChatMessage[] = [
      userMessage('u1'),
      toolRow('c1'),
      { ...systemRow('approval-1'), agentId: 'task-3', producerKind: 'agent' as const },
      toolRow('c2')
    ]
    const resolved = resolve({ messages, receipts: new Map([['approval-1', allowed]]) })
    expect(
      resolved.map((row) => row.workRun?.map((member: NativeChatMessage) => member.id) ?? null)
    ).toEqual([null, ['c1'], ['approval-1'], ['c2']])
    expect(resolved[2]?.joinsWorkRun === true).toBe(false)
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
    expect(resolved[1]?.workRunPlan?.steps.map((step: NativeChatWorkRunStep) => step.kind)).toEqual(
      ['tool', 'skill', 'approval', 'tool']
    )
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([
      false,
      false,
      true,
      true,
      true,
      false
    ])
  })

  it('draws a thought-only run at its first thought, the rest inside it', () => {
    const messages = [userMessage('u1'), thought('r1'), thought('r2'), answer('a1')]
    const resolved = resolve({ messages })
    expect(resolved[1]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual([
      'r1',
      'r2'
    ])
    expect(resolved[1]?.workRunPlan?.steps.map((step: NativeChatWorkRunStep) => step.kind)).toEqual(
      ['thought', 'thought']
    )
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([false, false, true, false])
  })

  it("keeps a subagent's thought out of the root thought's call-less run", () => {
    const messages: NativeChatMessage[] = [
      userMessage('u1'),
      thought('r1'),
      { ...thought('r2'), agentId: 'task-3', producerKind: 'agent' },
      answer('a1')
    ]
    const resolved = resolve({ messages })
    expect(resolved[1]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual(['r1'])
    expect(resolved[2]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual(['r2'])
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([false, false, false, false])
  })

  it('draws a skill and an answered approval with no calls as one run at the skill', () => {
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
      systemRow('skill-1'),
      systemRow('approval-1'),
      answer('a1')
    ]
    const resolved = resolve({
      messages,
      receipts: new Map([['approval-1', approval]]),
      skillUseIds: new Set(['skill-1'])
    })
    expect(resolved[1]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual([
      'skill-1',
      'approval-1'
    ])
    expect(resolved[1]?.workRunPlan?.steps.map((step: NativeChatWorkRunStep) => step.kind)).toEqual(
      ['skill', 'approval']
    )
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([false, false, true, false])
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
    const resolved = resolve({ messages, foldedTestResults: new Set(['t1', 't2']) })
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
})

const turnJournalFixture: NativeChatTurnJournal = {
  items: [
    {
      itemId: 'u1',
      revision: 1,
      sequence: 1,
      observedAt: 1_000,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'u1' }] }
    },
    {
      itemId: 'turn-1',
      revision: 1,
      sequence: 2,
      observedAt: 10_500,
      body: {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'completed',
        userItemId: 'u1',
        startedAt: 1_000,
        completedAt: 10_500
      }
    }
  ],
  submissions: []
}

// A component, not a host string: React Native's ElementType has no string members.
function PlanResult(_props: { plan: { workRuns: MobileNativeChatWorkRuns } }): null {
  return null
}

function DirectHarness({ withJournal }: { withJournal: boolean }): React.JSX.Element {
  const plan = useMobileNativeChatTranscriptRows({
    enabled: true,
    rows: [userMessage('u1'), { ...toolRow('a1'), timestamp: 10_000 }],
    turnKeys: ['u1', 'u1'],
    receipts: undefined,
    completedByTurn: {
      u1: { startedAt: 1_000, thinking: false, workedSeconds: 9, verdict: 'success' }
    },
    runningTurnKey: undefined,
    isWorking: false,
    promptPending: false,
    liveReasoningId: undefined,
    openMarkers: new Set(),
    turnJournal: withJournal ? turnJournalFixture : null
  })
  return createElement(PlanResult, { plan })
}

describe("how a turn's last run is bounded", () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  function boundaryAt(withJournal: boolean): number | undefined {
    act(() => {
      renderer = create(createElement(DirectHarness, { withJournal }))
    })
    const plan = renderer!.root.findByType(PlanResult).props.plan
    return plan.workRuns.plans.get(1)?.boundaryAt
  }

  it('reads the exact journal completion, past the whole-seconds count', () => {
    expect(boundaryAt(true)).toBe(10_500)
  })

  it('invents no boundary when the journal states none', () => {
    expect(boundaryAt(false)).toBeUndefined()
  })
})

describe('a plan-less run on the phone', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('shows a failed call output when only its result reports the error', () => {
    const blocks: NativeChatBlock[] = [
      { type: 'tool-call', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool-result', output: 'a.ts' },
      { type: 'tool-call', name: 'Bash', input: { command: 'pnpm build' } },
      { type: 'tool-result', output: 'build broke', isError: true }
    ]
    act(() => {
      renderer = create(createElement(ToolRun, { blocks, activeTurnIsWorking: false }))
    })
    const texts = renderer!.root
      .findAll((node) => String(node.type) === 'Text')
      .map((node) => String(node.children.join('')))
    expect(texts).toContain('build broke')
    expect(texts).not.toContain('a.ts')
    expect(texts.some((text) => text.includes('1 failed'))).toBe(true)
  })
})

describe('drawing a call-less run on its head row', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  const pressHeader = (): void => {
    act(() =>
      renderer!.root
        .find((node) => String(node.type) === 'Pressable' && node.props.accessibilityLiveRegion)
        .props.onPress()
    )
  }

  it('draws a thought-headed run with no calls, its thoughts inside it once', () => {
    const head = thought('r1')
    const member = thought('r2')
    const plan: MobileNativeChatRunPlan = {
      stepKeys: ['k-r1', 'k-r2'],
      steps: [
        { key: 'k-r1', kind: 'thought', running: false },
        { key: 'k-r2', kind: 'thought', running: false }
      ],
      blockSteps: new Map(),
      rowSteps: new Map([
        [head.id, 'k-r1'],
        [member.id, 'k-r2']
      ])
    }
    act(() => {
      renderer = create(
        createElement(MobileNativeChatMessage, {
          message: head,
          workRun: [head, member],
          workRunPlan: plan,
          runAsideRows: { skillUses: new Map(), receipts: null },
          structuredActivityUi: true,
          activeTurnIsWorking: false
        })
      )
    })
    const brains = () => renderer!.root.findAll((node) => String(node.type) === 'Brain')
    expect(brains()).toHaveLength(0)
    pressHeader()
    expect(brains()).toHaveLength(2)
  })

  it('draws an approval-headed run with the receipt inside it once', () => {
    const receipt: NativeChatResolvedPrompt = {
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
    const head: NativeChatMessage = {
      id: 'approval-1',
      role: 'system',
      blocks: [{ type: 'text', text: 'Run a command' }],
      timestamp: null,
      source: 'transcript'
    }
    const plan: MobileNativeChatRunPlan = {
      stepKeys: ['k-a1'],
      steps: [{ key: 'k-a1', kind: 'approval', decision: 'allowed', resolvedAt: 5_000 }],
      blockSteps: new Map(),
      rowSteps: new Map([[head.id, 'k-a1']])
    }
    act(() => {
      renderer = create(
        createElement(MobileNativeChatMessage, {
          message: head,
          receipt,
          workRun: [head],
          workRunPlan: plan,
          runAsideRows: { skillUses: new Map(), receipts: new Map([[head.id, receipt]]) },
          structuredActivityUi: true,
          activeTurnIsWorking: false
        })
      )
    })
    // Host nodes only: the View mock renders a host View carrying the same testID.
    const receipts = () =>
      renderer!.root.findAll(
        (node) =>
          String(node.type) === 'View' && node.props.testID === 'native-chat-approval-receipt'
      )
    expect(receipts()).toHaveLength(0)
    pressHeader()
    expect(receipts()).toHaveLength(1)
  })

  it('draws a skill-headed run with the skill row inside it once', () => {
    const skill: AgentJournalSkillUseItem = {
      kind: 'skill-use',
      name: 'triage',
      path: 'skills/triage/SKILL.md',
      origin: 'agent'
    }
    const head: NativeChatMessage = {
      id: 'skill-1',
      role: 'system',
      blocks: [{ type: 'text', text: 'Used skill triage' }],
      timestamp: null,
      source: 'transcript'
    }
    const plan: MobileNativeChatRunPlan = {
      stepKeys: ['k-s1'],
      steps: [{ key: 'k-s1', kind: 'skill' }],
      blockSteps: new Map(),
      rowSteps: new Map([[head.id, 'k-s1']])
    }
    act(() => {
      renderer = create(
        createElement(MobileNativeChatMessage, {
          message: head,
          skillUse: skill,
          workRun: [head],
          workRunPlan: plan,
          runAsideRows: { skillUses: new Map([[head.id, skill]]), receipts: null },
          structuredActivityUi: true,
          activeTurnIsWorking: false
        })
      )
    })
    const skills = () =>
      renderer!.root.findAll(
        (node) => node.props.accessibilityLabel === "Used skill triage, agent's choice"
      )
    expect(skills()).toHaveLength(0)
    pressHeader()
    expect(skills()).toHaveLength(1)
  })
})

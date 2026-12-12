import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentChildRowContextForSessionStream } from '../../../src/shared/agent-child-row-stream-context'
import type { AgentChildWorkView } from '../../../src/shared/agent-status-child-work-view'
import type { AgentSessionBackgroundTaskState } from '../../../src/shared/agent-session-wire'
import { structuredSessionBackgroundTasksView } from '../../../src/shared/structured-session-background-tasks-view'
import type { NativeChatTaskRow } from '../../../src/shared/native-chat-task-roster'
import type { NativeChatSubagentDetails } from '../../../src/shared/native-chat-subagent-details'
import { MobileNativeChatBackgroundTasks } from './MobileNativeChatBackgroundTasks'
import { MobileNativeChatSubagentDetailsContext } from './mobile-native-chat-subagent-details-context'
import { colors } from '../theme/mobile-theme'

const NOW = 10_000_000
const windowWidth = vi.hoisted(() => ({ value: 430 }))

vi.mock('react-native', () => ({
  Dimensions: { get: () => ({ width: windowWidth.value, height: 900 }) },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  Activity: 'Activity',
  Bot: 'Bot',
  ChevronDown: 'ChevronDown',
  CircleAlert: 'CircleAlert',
  CircleHelp: 'CircleHelp',
  SquareTerminal: 'SquareTerminal',
  Workflow: 'Workflow'
}))
vi.mock('../components/AgentStateDot', () => ({
  AGENT_WORKING_COLOR: '#6fb3ff',
  AgentStateDot: 'AgentStateDot'
}))
vi.mock('../hooks/use-now', () => ({ useNow: () => NOW }))

function view(id: string, overrides: Partial<AgentChildWorkView> = {}): AgentChildWorkView {
  return {
    id,
    providerId: `task-${id}`,
    kind: 'agent',
    description: `review ${id}`,
    state: 'working',
    membership: 'live',
    firstObservedAt: NOW - 65_000,
    observedAt: NOW - 1_000,
    stoppable: true,
    invocation: { invocationId: `spawn-${id}`, generation: 1 },
    ...overrides
  }
}

type Props = Parameters<typeof MobileNativeChatBackgroundTasks>[0]
type StopResult = Awaited<ReturnType<Props['tasks']['stop']>>

const REJECTED: StopResult = { status: 'rejected' }
const UNCONFIRMED: StopResult = { status: 'unknown' }
const STOPPED: StopResult = { status: 'accepted', value: { cancelled: true }, sameFence: true }
const NOTHING_STOPPED: StopResult = {
  status: 'accepted',
  value: { cancelled: false },
  sameFence: true
}

function tasksFor(
  state: AgentSessionBackgroundTaskState | null,
  options: {
    streamLive?: boolean
    hostClockOffsetMs?: number
    stop?: Props['tasks']['stop']
  } = {}
): Props['tasks'] {
  return {
    view: structuredSessionBackgroundTasksView(state, null),
    rowContext: agentChildRowContextForSessionStream(
      options.streamLive ?? true,
      options.hostClockOffsetMs ?? 0
    ),
    sessionKey: 'session-a',
    stop: options.stop ?? vi.fn(async () => REJECTED)
  }
}

describe('MobileNativeChatBackgroundTasks', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    windowWidth.value = 430
  })

  function mount(tasks: Props['tasks']): ReactTestRenderer {
    act(() => renderer?.unmount())
    const mounted = create(createElement('View'))
    renderer = mounted
    act(() => {
      mounted.update(createElement(MobileNativeChatBackgroundTasks, { tasks }))
    })
    return mounted
  }

  function textOf(node: ReactTestInstance): string {
    return node.children
      .map((child) => (typeof child === 'string' ? child : textOf(child)))
      .join('')
  }

  function styleOf(node: ReactTestInstance): Record<string, unknown> {
    const rendered: unknown =
      typeof node.props.style === 'function'
        ? node.props.style({ pressed: false })
        : node.props.style
    const parts = Array.isArray(rendered) ? rendered : [rendered]
    return Object.assign(
      {},
      ...parts.filter(
        (part): part is Record<string, unknown> => typeof part === 'object' && part !== null
      )
    )
  }

  function header(mounted: ReactTestRenderer): ReactTestInstance {
    return mounted.root.findAll(
      (node) =>
        String(node.type) === 'Pressable' && node.props.accessibilityState?.expanded !== undefined
    )[0]!
  }

  function expand(mounted: ReactTestRenderer): void {
    act(() => header(mounted).props.onPress())
  }

  function stopButtons(mounted: ReactTestRenderer): ReactTestInstance[] {
    return mounted.root.findAll(
      (node) =>
        String(node.type) === 'Pressable' &&
        typeof node.props.accessibilityLabel === 'string' &&
        node.props.accessibilityLabel.startsWith('Stop')
    )
  }

  it('draws nothing while no child work runs', () => {
    expect(mount(tasksFor(null)).toJSON()).toBeNull()
    expect(
      mount(
        tasksFor({ state: 'monitoring', settledTasks: [{ id: 'old', kind: 'agent' }] })
      ).toJSON()
    ).toBeNull()
  })

  it('counts by kind on a wide strip and drops to a total once narrow', () => {
    const mounted = mount(
      tasksFor({
        state: 'monitoring',
        children: [view('a'), view('b'), view('s', { kind: 'command', description: 'npm test' })]
      })
    )
    expect(header(mounted).props.accessibilityLabel).toBe('2 agents · 1 shell')
    const strip = mounted.root.find((node) => node.props.testID === 'background-tasks-strip')
    act(() => strip.props.onLayout({ nativeEvent: { layout: { width: 343 } } }))
    expect(header(mounted).props.accessibilityLabel).toBe('3 background tasks')
  })

  it('starts narrow on a phone-width window, as desktop starts from its viewport', () => {
    windowWidth.value = 375
    const mounted = mount(
      tasksFor({
        state: 'monitoring',
        children: [view('a'), view('s', { kind: 'command', description: 'npm test' })]
      })
    )
    expect(header(mounted).props.accessibilityLabel).toBe('2 background tasks')
  })

  it('leads with a waiting agent and its reason', () => {
    const mounted = mount(
      tasksFor({ state: 'monitoring', children: [view('a', { state: 'waiting' })] })
    )
    expect(header(mounted).props.accessibilityLabel).toBe('1 agent waiting — needs approval')
  })

  it('opens to rows grouped by kind, with tokens and elapsed', () => {
    const mounted = mount(
      tasksFor({ state: 'monitoring', children: [view('a', { totalTokens: 18_130 })] })
    )
    expect(
      mounted.root.findAll((node) => node.props.testID === 'background-task-row')
    ).toHaveLength(0)
    expand(mounted)
    const rows = mounted.root.findAll((node) => node.props.testID === 'background-task-row')
    expect(rows.map(textOf)).toEqual(['review a · Agent18.1k · 1m 5s'])
    // Uppercased by style, so a screen reader hears the word itself.
    const label = mounted.root.find(
      (node) => String(node.type) === 'Text' && node.props.children === 'Agents'
    )
    expect(label.props.style).toMatchObject({ textTransform: 'uppercase' })
  })

  it('keeps the collapsed header compact and requests a 44pt hit rectangle', () => {
    const mounted = mount(tasksFor({ state: 'monitoring', children: [view('a')] }))
    const toggle = header(mounted)
    const style = styleOf(toggle)
    expect(style.minHeight).toBe(36)
    expect(toggle.props.hitSlop).toBe(4)
    // Requested geometry only: the native parent can bound hitSlop.
    expect(Number(style.minHeight) + 2 * toggle.props.hitSlop).toBe(44)
    expect(style.height).toBeUndefined()
    expect(style.maxHeight).toBeUndefined()
    expect(toggle.props.accessibilityState.expanded).toBe(false)
    expand(mounted)
    expect(header(mounted).props.accessibilityState.expanded).toBe(true)
    expand(mounted)
    expect(header(mounted).props.accessibilityState.expanded).toBe(false)
  })

  it('uses compact rows and Stop controls with tight group spacing', () => {
    const mounted = mount(
      tasksFor({ state: 'monitoring', supportsTaskStop: true, children: [view('a'), view('b')] })
    )
    expand(mounted)
    const rows = mounted.root.findAll((node) => node.props.testID === 'background-task-row')
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.type).toBe('View')
      expect(row.props.hitSlop).toBeUndefined()
      expect(styleOf(row).minHeight).toBe(32)
    }
    const stops = stopButtons(mounted)
    expect(stops).toHaveLength(2)
    for (const stop of stops) {
      const style = styleOf(stop)
      expect(style).toMatchObject({ minHeight: 32, minWidth: 44 })
      expect(stop.props.hitSlop).toBe(6)
      expect(Number(style.minHeight) + 2 * stop.props.hitSlop).toBe(44)
    }
    const label = mounted.root.find(
      (node) => String(node.type) === 'Text' && node.props.children === 'Agents'
    )
    expect(label.parent?.props.style).toMatchObject({ paddingTop: 4, paddingBottom: 4 })
    expect(styleOf(label).paddingBottom).toBe(2)
  })

  it('lets compact content grow with Dynamic Type and ellipsizes single-line fields', () => {
    windowWidth.value = 320
    const mounted = mount(
      tasksFor({
        state: 'monitoring',
        supportsTaskStop: true,
        children: [view('a', { state: 'waiting', description: 'A long agent task '.repeat(20) })]
      })
    )
    expand(mounted)
    const row = mounted.root.find((node) => node.props.testID === 'background-task-row')
    const rowText = row.find(
      (node) => String(node.type) === 'Text' && node.props.numberOfLines === 1
    )
    expect(rowText.props.ellipsizeMode).toBe('tail')
    expect(styleOf(rowText)).toMatchObject({ flex: 1, minWidth: 0, fontSize: 12 })
    const headerTexts = header(mounted).findAll((node) => String(node.type) === 'Text')
    for (const text of headerTexts) {
      expect(text.props).toMatchObject({ numberOfLines: 1, ellipsizeMode: 'tail' })
      expect(styleOf(text)).toMatchObject({ flexShrink: 1, fontSize: 12 })
    }
    for (const node of mounted.root.findAll((node) =>
      ['View', 'Text', 'Pressable'].includes(String(node.type))
    )) {
      expect(styleOf(node).height).toBeUndefined()
      expect(styleOf(node).maxHeight).toBeUndefined()
      expect(styleOf(node).lineHeight).toBeUndefined()
      if (String(node.type) === 'Text') {
        expect(node.props.allowFontScaling).not.toBe(false)
        expect(node.props.maxFontSizeMultiplier).toBeUndefined()
      }
    }
  })

  it('stops one row by its provider id and holds its button while the Stop is on its way', async () => {
    let finish: (result: StopResult) => void = () => {}
    const stop = vi.fn(() => new Promise<StopResult>((resolve) => (finish = resolve)))
    const mounted = mount(
      tasksFor(
        {
          state: 'monitoring',
          supportsTaskStop: true,
          children: [view('a'), view('b', { stoppable: false })]
        },
        { stop }
      )
    )
    expand(mounted)
    const buttons = stopButtons(mounted)
    expect(buttons.map((button) => button.props.accessibilityLabel)).toEqual(['Stop review a'])
    act(() => buttons[0]!.props.onPress())
    act(() => buttons[0]!.props.onPress())
    expect(stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledWith('task-a')
    expect(stopButtons(mounted)[0]!.props.disabled).toBe(true)
    // Unconfirmed: the row is the verdict, so its Stop is offered again.
    await act(async () => finish(UNCONFIRMED))
    expect(stopButtons(mounted)[0]!.props.disabled).toBe(false)
  })

  it('keeps a confirmed Stop held until its row leaves, and offers it again if the row comes back', async () => {
    let finish: (result: StopResult) => void = () => {}
    const stop = vi.fn(() => new Promise<StopResult>((resolve) => (finish = resolve)))
    const running = { state: 'monitoring' as const, supportsTaskStop: true }
    const mounted = mount(tasksFor({ ...running, children: [view('a'), view('b')] }, { stop }))
    const show = (children: AgentChildWorkView[]) =>
      act(() => {
        mounted.update(
          createElement(MobileNativeChatBackgroundTasks, {
            tasks: tasksFor({ ...running, children }, { stop })
          })
        )
      })
    expand(mounted)
    act(() => stopButtons(mounted)[0]!.props.onPress())
    await act(async () => finish(STOPPED))
    expect(stopButtons(mounted).map((button) => button.props.disabled)).toEqual([true, false])
    show([view('b')])
    show([view('a'), view('b')])
    expect(stopButtons(mounted).map((button) => button.props.disabled)).toEqual([false, false])
    act(() => stopButtons(mounted)[0]!.props.onPress())
    await act(async () => finish(NOTHING_STOPPED))
    expect(stopButtons(mounted)[0]!.props.disabled).toBe(false)
  })

  it("offers Stop again on a helper's next run, which reuses the stopped run's row id", async () => {
    let finish: (result: StopResult) => void = () => {}
    const stop = vi.fn(() => new Promise<StopResult>((resolve) => (finish = resolve)))
    const running = { state: 'monitoring' as const, supportsTaskStop: true }
    const mounted = mount(tasksFor({ ...running, children: [view('a')] }, { stop }))
    expand(mounted)
    act(() => stopButtons(mounted)[0]!.props.onPress())
    await act(async () => finish(STOPPED))
    expect(stopButtons(mounted)[0]!.props.disabled).toBe(true)
    // The helper's next run, with no render between: same provider id, a new invocation.
    act(() => {
      mounted.update(
        createElement(MobileNativeChatBackgroundTasks, {
          tasks: tasksFor(
            {
              ...running,
              children: [view('a', { invocation: { invocationId: 'turn-2', generation: 2 } })]
            },
            { stop }
          )
        })
      )
    })
    expect(stopButtons(mounted)[0]!.props.disabled).toBe(false)
  })

  it('stops a backgrounded Codex command by its own id, and offers none on the subagent beside it', () => {
    const stop = vi.fn(async () => REJECTED)
    const mounted = mount(
      tasksFor(
        {
          state: 'monitoring',
          supportsTaskStop: true,
          children: [
            view('agent', { providerId: 'codex-agent:child-1', stoppable: false }),
            view('cmd', {
              kind: 'command',
              providerId: 'codex-command:exec-1',
              description: 'pnpm dev'
            })
          ]
        },
        { stop }
      )
    )
    expand(mounted)
    const buttons = stopButtons(mounted)
    expect(buttons.map((button) => button.props.accessibilityLabel)).toEqual(['Stop pnpm dev'])
    act(() => buttons[0]!.props.onPress())
    expect(stop).toHaveBeenCalledWith('codex-command:exec-1')
  })

  it('stops a Grok background command and the Grok subagent beside it by their own ids', () => {
    const stop = vi.fn(async () => REJECTED)
    const mounted = mount(
      tasksFor(
        {
          state: 'monitoring',
          supportsTaskStop: true,
          supportsStopAll: false,
          children: [
            view('agent', { providerId: 'subagent-1', description: 'Review the diff' }),
            view('cmd', {
              kind: 'command',
              providerId: 'acp-task:01a10366',
              description: 'Run the dev server'
            })
          ]
        },
        { stop }
      )
    )
    expand(mounted)
    const buttons = stopButtons(mounted)
    const labels = buttons.map((button) => button.props.accessibilityLabel)
    expect(labels).toEqual(
      expect.arrayContaining(['Stop Run the dev server', 'Stop Review the diff'])
    )
    expect(labels).not.toContain('Stop background tasks')
    act(() => buttons[labels.indexOf('Stop Run the dev server')]!.props.onPress())
    expect(stop).toHaveBeenCalledWith('acp-task:01a10366')
  })

  it('offers Stop all only to a host with no per-row stop that still accepts one', async () => {
    let finish: (result: StopResult) => void = () => {}
    const stop = vi.fn(() => new Promise<StopResult>((resolve) => (finish = resolve)))
    const fallback = mount(tasksFor({ state: 'monitoring', children: [view('a')] }, { stop }))
    expand(fallback)
    expect(stopButtons(fallback).map((button) => button.props.accessibilityLabel)).toEqual([
      'Stop background tasks'
    ])
    const button = stopButtons(fallback)[0]!
    expect(styleOf(button)).toMatchObject({ minHeight: 32, minWidth: 44 })
    expect(button.props.hitSlop).toBe(6)
    expect(Number(styleOf(button).minHeight) + 2 * button.props.hitSlop).toBe(44)
    act(() => button.props.onPress())
    act(() => button.props.onPress())
    expect(stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledWith(undefined)
    expect(stopButtons(fallback)[0]!.props.disabled).toBe(true)
    await act(async () => finish(STOPPED))
    expect(stopButtons(fallback)[0]!.props.disabled).toBe(false)
    const none = mount(
      tasksFor({ state: 'monitoring', supportsStopAll: false, children: [view('a')] })
    )
    expand(none)
    expect(stopButtons(none)).toEqual([])
  })

  it("reads an older host's task roster when it publishes no child views", () => {
    const mounted = mount(
      tasksFor({
        state: 'monitoring',
        tasks: [
          { id: 'a', kind: 'agent', state: 'working', startedAt: NOW - 1_000 },
          { id: 'b', kind: 'agent', state: 'waiting', startedAt: NOW - 1_000 }
        ]
      })
    )
    expect(header(mounted).props.accessibilityLabel).toBe('2 agents — 1 working, 1 waiting')
    expand(mounted)
    expect(
      mounted.root.findAll((node) => node.props.testID === 'background-task-row').map(textOf)
    ).toEqual(['Background agent1s', 'Background agent · needs approval1s'])
  })

  it("reads elapsed on the host's clock when the phone's runs ahead", () => {
    // The phone is 30 s ahead of the host that stamped the child's start.
    const mounted = mount(
      tasksFor(
        { state: 'monitoring', children: [view('a', { totalTokens: 900 })] },
        { hostClockOffsetMs: 30_000 }
      )
    )
    expand(mounted)
    expect(
      mounted.root.findAll((node) => node.props.testID === 'background-task-row').map(textOf)
    ).toEqual(['review a · Agent900 · 35s'])
  })

  it('starts narrow when the window less its margins is narrow', () => {
    windowWidth.value = 400
    const mounted = mount(
      tasksFor({
        state: 'monitoring',
        children: [view('a'), view('s', { kind: 'command', description: 'npm test' })]
      })
    )
    expect(header(mounted).props.accessibilityLabel).toBe('2 background tasks')
  })

  it('keeps one kind in its state forms on a phone-width strip', () => {
    windowWidth.value = 375
    const waiting = mount(
      tasksFor({
        state: 'monitoring',
        children: [view('a', { state: 'waiting' }), view('b', { state: 'waiting' })]
      })
    )
    expect(header(waiting).props.accessibilityLabel).toBe('2 agents waiting — needs approval')
    const mixed = mount(
      tasksFor({ state: 'monitoring', children: [view('a'), view('b', { state: 'waiting' })] })
    )
    expect(header(mixed).props.accessibilityLabel).toBe('2 agents — 1 working, 1 waiting')
  })

  it('cuts the header off on one line on the smallest phones, never wrapping it', () => {
    windowWidth.value = 320
    const mounted = mount(
      tasksFor({
        state: 'monitoring',
        children: [view('a'), view('b', { state: 'waiting' }), view('c', { state: 'unverifiable' })]
      })
    )
    const texts = header(mounted).findAll((node) => String(node.type) === 'Text')
    expect(texts.length).toBeGreaterThan(0)
    expect(texts.map((text) => [text.props.numberOfLines, text.props.ellipsizeMode])).toEqual(
      texts.map(() => [1, 'tail'])
    )
  })

  it('claims no live work once the stream is lost', () => {
    const mounted = mount(
      tasksFor({ state: 'monitoring', children: [view('a'), view('b')] }, { streamLive: false })
    )
    expect(header(mounted).props.accessibilityLabel).toBe('2 agents with status unavailable')
    expand(mounted)
    const dots = mounted.root.findAll((node) => String(node.type) === 'AgentStateDot')
    expect(dots.map((dot) => dot.props.state)).toEqual(['unverifiable', 'unverifiable'])
    expect(textOf(mounted.root)).toContain('review a · No update in 0m')
  })
})

describe('selecting a task in the strip (SC-12)', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  const waiting: NativeChatTaskRow = {
    id: 'agent-3',
    kind: 'agent',
    label: 'T3',
    state: 'needs-you',
    promptId: 'approval-3'
  }
  const working: NativeChatTaskRow = { id: 'agent-1', kind: 'agent', label: 'T1', state: 'working' }
  const details = new Map<string, NativeChatSubagentDetails>([
    [
      'agent-1',
      {
        messages: [
          {
            id: 'child-1',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'Ran the shared-skills tests.' }],
            timestamp: null,
            source: 'transcript',
            agentId: 'agent-1'
          }
        ]
      }
    ]
  ])

  function mount(onOpenPrompt: (promptId: string) => void): ReactTestRenderer {
    const mounted = create(createElement('View'))
    renderer = mounted
    act(() => {
      mounted.update(
        createElement(
          MobileNativeChatSubagentDetailsContext.Provider,
          { value: details },
          createElement(MobileNativeChatBackgroundTasks, {
            tasks: {
              view: structuredSessionBackgroundTasksView(null, null),
              rowContext: agentChildRowContextForSessionStream(true, 0),
              sessionKey: 'session-a',
              stop: vi.fn(async () => REJECTED)
            },
            roster: { running: 2, needsYou: 1, runningTasks: [working, waiting] },
            onOpenPrompt
          })
        )
      )
    })
    return mounted
  }

  function header(mounted: ReactTestRenderer): ReactTestInstance {
    return mounted.root.find(
      (node) =>
        String(node.type) === 'Pressable' &&
        node.props.accessibilityLabel === '2 tasks running, 1 needs you'
    )
  }

  function textOf(node: ReactTestInstance): string {
    return node.children
      .map((child) => (typeof child === 'string' ? child : textOf(child)))
      .join('')
  }

  function row(mounted: ReactTestRenderer, label: string): ReactTestInstance {
    return mounted.root.find(
      (node) =>
        node.props.testID === 'background-task-roster-row' &&
        String(node.props.accessibilityLabel).startsWith(`${label},`)
    )
  }

  it('opens the prompt a waiting subagent asked and folds the list so the prompt shows', () => {
    const onOpenPrompt = vi.fn()
    const mounted = mount(onOpenPrompt)
    act(() => header(mounted).props.onPress())
    act(() => row(mounted, 'T3').props.onPress())
    expect(onOpenPrompt).toHaveBeenCalledWith('approval-3')
    expect(header(mounted).props.accessibilityState).toEqual({ expanded: false })
  })

  it("opens a working subagent's detail beneath its row, and closes it on a second press", () => {
    const onOpenPrompt = vi.fn()
    const mounted = mount(onOpenPrompt)
    act(() => header(mounted).props.onPress())
    const detail = () =>
      mounted.root.findAll((node) => node.props.testID === 'background-task-roster-detail')
    expect(detail()).toHaveLength(0)
    act(() => row(mounted, 'T1').props.onPress())
    expect(row(mounted, 'T1').props.accessibilityState).toEqual({ expanded: true })
    expect(detail().map(textOf)).toEqual([expect.stringContaining('Ran the shared-skills tests.')])
    act(() => row(mounted, 'T1').props.onPress())
    expect(detail()).toHaveLength(0)
    expect(onOpenPrompt).not.toHaveBeenCalled()
  })
})

describe('a background task selected on its card or in the strip (SC-12)', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  // The host row's provider id is the id the chat's roster names the task by.
  const tasks = tasksFor({
    state: 'monitoring',
    children: [view('s', { kind: 'command', description: 'npm test' })]
  })

  function command(overrides: Partial<NativeChatTaskRow> = {}): NativeChatTaskRow {
    return { id: 'task-s', kind: 'task', label: 'npm test', state: 'needs-you', ...overrides }
  }

  function element(task: NativeChatTaskRow, props: Partial<Props> = {}) {
    return createElement(MobileNativeChatBackgroundTasks, {
      tasks,
      roster: { running: 1, needsYou: 1, runningTasks: [task] },
      ...props
    })
  }

  function mount(task: NativeChatTaskRow, props: Partial<Props> = {}): ReactTestRenderer {
    const mounted = create(createElement('View'))
    renderer = mounted
    act(() => mounted.update(element(task, props)))
    return mounted
  }

  function header(mounted: ReactTestRenderer): ReactTestInstance {
    return mounted.root.findAll(
      (node) =>
        String(node.type) === 'Pressable' && node.props.accessibilityState?.expanded !== undefined
    )[0]!
  }

  function selectable(mounted: ReactTestRenderer): ReactTestInstance[] {
    return mounted.root.findAll(
      (node) =>
        String(node.type) === 'Pressable' &&
        node.props.accessibilityRole === 'button' &&
        String(node.props.accessibilityLabel).startsWith('npm test,')
    )
  }

  it('opens the prompt a waiting command asked when its row is pressed, and folds the list', () => {
    const onOpenPrompt = vi.fn()
    const mounted = mount(command({ promptId: 'approval-9' }), { onOpenPrompt })
    act(() => header(mounted).props.onPress())
    const [row] = selectable(mounted)
    act(() => row?.props.onPress())
    expect(onOpenPrompt).toHaveBeenCalledWith('approval-9')
    expect(header(mounted).props.accessibilityState).toEqual({ expanded: false })
  })

  it('leaves a command row with no prompt to show itself, with nothing to press', () => {
    const mounted = mount(command())
    act(() => header(mounted).props.onPress())
    expect(selectable(mounted)).toHaveLength(0)
  })

  it('opens the list to the row of a command selected on its card, and again on a second selection', () => {
    const task = command()
    const mounted = mount(task, { revealed: null })
    expect(header(mounted).props.accessibilityState).toEqual({ expanded: false })
    const row = () => mounted.root.find((node) => node.props.testID === 'background-task-row')

    act(() => mounted.update(element(task, { revealed: { taskId: 'task-s' } })))
    expect(header(mounted).props.accessibilityState).toEqual({ expanded: true })
    expect(row().props.style).toContainEqual(
      expect.objectContaining({ backgroundColor: colors.bgRaised })
    )

    act(() => header(mounted).props.onPress())
    act(() => mounted.update(element(task, { revealed: { taskId: 'task-s' } })))
    expect(header(mounted).props.accessibilityState).toEqual({ expanded: true })
  })
})

describe('the strip opened to a task selected on its card', () => {
  let renderer: ReactTestRenderer | null = null
  const ROW_HEIGHT = 44

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  const agents: NativeChatTaskRow[] = Array.from({ length: 12 }, (_, index) => ({
    id: `agent-${index}`,
    kind: 'agent',
    label: `agent ${index}`,
    state: 'working'
  }))

  function element(revealed: Props['revealed']) {
    return createElement(MobileNativeChatBackgroundTasks, {
      tasks: tasksFor(null),
      roster: { running: agents.length, needsYou: 0, runningTasks: agents },
      revealed
    })
  }

  // react-test-renderer lays nothing out: each roster row reports its place by its index
  function mountMeasured(): { mounted: ReactTestRenderer; scrollTo: ReturnType<typeof vi.fn> } {
    const scrollTo = vi.fn()
    const content = { list: true }
    const mounted = create(createElement('View'), {
      createNodeMock: (node) => {
        const prop = (name: string): unknown =>
          typeof node.props === 'object' && node.props !== null
            ? Reflect.get(node.props, name)
            : undefined
        if (node.type === 'ScrollView') {
          return { scrollTo }
        }
        if (prop('testID') === 'background-tasks-content') {
          return content
        }
        const index = /^agent (\d+),/.exec(String(prop('accessibilityLabel')))?.[1]
        return index === undefined
          ? null
          : {
              measureLayout: (
                relativeTo: unknown,
                onSuccess: (left: number, top: number, width: number, height: number) => void
              ) => {
                if (relativeTo === content) {
                  onSuccess(0, Number(index) * ROW_HEIGHT, 300, ROW_HEIGHT)
                }
              }
            }
      }
    })
    renderer = mounted
    act(() => mounted.update(element(null)))
    return { mounted, scrollTo }
  }

  it('opens a long list scrolled to the late row selected on its card', () => {
    const { mounted, scrollTo } = mountMeasured()
    act(() => mounted.update(element({ taskId: 'agent-11' })))
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ y: 11 * ROW_HEIGHT, animated: false })
  })

  it('scrolls again on each new selection while open, and not on a redraw', () => {
    const { mounted, scrollTo } = mountMeasured()
    const first = { taskId: 'agent-11' }
    act(() => mounted.update(element(first)))
    act(() => mounted.update(element(first)))
    expect(scrollTo).toHaveBeenCalledTimes(1)

    // the reader scrolled away; the same task selected again brings its row back
    act(() => mounted.update(element({ taskId: 'agent-11' })))
    expect(scrollTo).toHaveBeenCalledTimes(2)
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 11 * ROW_HEIGHT, animated: false })

    act(() => mounted.update(element({ taskId: 'agent-3' })))
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 3 * ROW_HEIGHT, animated: false })
  })
})

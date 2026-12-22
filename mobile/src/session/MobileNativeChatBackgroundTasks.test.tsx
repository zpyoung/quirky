import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentChildRowContextForSessionStream } from '../../../src/shared/agent-child-row-stream-context'
import type { AgentChildWorkView } from '../../../src/shared/agent-status-child-work-view'
import type { AgentSessionBackgroundTaskState } from '../../../src/shared/agent-session-wire'
import { structuredSessionBackgroundTasksView } from '../../../src/shared/structured-session-background-tasks-view'
import { mountTree } from '../test-support/mounted-react'
import { MobileNativeChatBackgroundTasks } from './MobileNativeChatBackgroundTasks'

const NOW = 10_000_000
const windowWidth = vi.hoisted(() => ({ value: 430 }))

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Dimensions: { get: () => ({ width: windowWidth.value, height: 900 }) }
  })
)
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

type Monitoring = Omit<Extract<AgentSessionBackgroundTaskState, object>, 'state'>

const monitoring = (
  fields: Monitoring,
  options: Parameters<typeof tasksFor>[1] = {}
): Props['tasks'] => tasksFor({ state: 'monitoring', ...fields }, options)

const shell = view('s', { kind: 'command', description: 'npm test' })

/** A Stop that stays in flight until `finish` answers the latest call. */
function heldStop() {
  let answer: (result: StopResult) => void = () => {}
  return {
    stop: vi.fn(() => new Promise<StopResult>((resolve) => (answer = resolve))),
    finish: (result: StopResult) => act(async () => answer(result))
  }
}

describe('MobileNativeChatBackgroundTasks', () => {
  afterEach(() => {
    windowWidth.value = 430
  })

  const element = (tasks: Props['tasks']) =>
    createElement(MobileNativeChatBackgroundTasks, { tasks })
  const mount = (tasks: Props['tasks']): ReactTestRenderer => mountTree(element(tasks))
  const redraw = (mounted: ReactTestRenderer, tasks: Props['tasks']) =>
    act(() => mounted.update(element(tasks)))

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
  const headerLabel = (mounted: ReactTestRenderer): unknown =>
    header(mounted).props.accessibilityLabel
  const press = (node: ReactTestInstance) => act(() => node.props.onPress())
  const expand = (mounted: ReactTestRenderer) => press(header(mounted))
  const rows = (mounted: ReactTestRenderer) =>
    mounted.root.findAll((node) => node.props.testID === 'background-task-row')
  const textNodes = (node: ReactTestInstance) =>
    node.findAll((child) => String(child.type) === 'Text')
  const groupLabel = (mounted: ReactTestRenderer) =>
    textNodes(mounted.root).find((node) => node.props.children === 'Agents')!

  function stopButtons(mounted: ReactTestRenderer): ReactTestInstance[] {
    return mounted.root.findAll(
      (node) =>
        String(node.type) === 'Pressable' &&
        typeof node.props.accessibilityLabel === 'string' &&
        node.props.accessibilityLabel.startsWith('Stop')
    )
  }
  const stopLabels = (mounted: ReactTestRenderer): unknown[] =>
    stopButtons(mounted).map((button) => button.props.accessibilityLabel)
  const stopDisabled = (mounted: ReactTestRenderer): unknown[] =>
    stopButtons(mounted).map((button) => button.props.disabled)
  const pressStop = (mounted: ReactTestRenderer, index = 0) => press(stopButtons(mounted)[index]!)

  function expectStopTarget(stop: ReactTestInstance): void {
    const style = styleOf(stop)
    expect(style).toMatchObject({ minHeight: 32, minWidth: 44 })
    expect(stop.props.hitSlop).toBe(6)
    expect(Number(style.minHeight) + 2 * stop.props.hitSlop).toBe(44)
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
    const mounted = mount(monitoring({ children: [view('a'), view('b'), shell] }))
    expect(headerLabel(mounted)).toBe('2 agents · 1 shell')
    const strip = mounted.root.find((node) => node.props.testID === 'background-tasks-strip')
    act(() => strip.props.onLayout({ nativeEvent: { layout: { width: 343 } } }))
    expect(headerLabel(mounted)).toBe('3 background tasks')
  })

  it.each([
    {
      name: 'starts narrow on a phone-width window, as desktop starts from its viewport',
      width: 375,
      children: [view('a'), shell],
      label: '2 background tasks'
    },
    {
      name: 'starts narrow when the window less its margins is narrow',
      width: 400,
      children: [view('a'), shell],
      label: '2 background tasks'
    },
    {
      name: 'leads with a waiting agent and its reason',
      width: 430,
      children: [view('a', { state: 'waiting' })],
      label: '1 agent waiting — needs approval'
    },
    {
      name: 'keeps one waiting kind in its state form on a phone-width strip',
      width: 375,
      children: [view('a', { state: 'waiting' }), view('b', { state: 'waiting' })],
      label: '2 agents waiting — needs approval'
    },
    {
      name: 'keeps one mixed kind in its state form on a phone-width strip',
      width: 375,
      children: [view('a'), view('b', { state: 'waiting' })],
      label: '2 agents — 1 working, 1 waiting'
    }
  ])('$name', ({ width, children, label }) => {
    windowWidth.value = width
    expect(headerLabel(mount(monitoring({ children })))).toBe(label)
  })

  it('opens to rows grouped by kind, with tokens and elapsed', () => {
    const mounted = mount(monitoring({ children: [view('a', { totalTokens: 18_130 })] }))
    expect(rows(mounted)).toHaveLength(0)
    expand(mounted)
    expect(rows(mounted).map(textOf)).toEqual(['review a · Agent18.1k · 1m 5s'])
    // Uppercased by style, so a screen reader hears the word itself.
    expect(groupLabel(mounted).props.style).toMatchObject({ textTransform: 'uppercase' })
  })

  it('keeps the collapsed header compact and requests a 44pt hit rectangle', () => {
    const mounted = mount(monitoring({ children: [view('a')] }))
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
    const mounted = mount(monitoring({ supportsTaskStop: true, children: [view('a'), view('b')] }))
    expand(mounted)
    expect(rows(mounted)).toHaveLength(2)
    for (const row of rows(mounted)) {
      expect(row.type).toBe('View')
      expect(row.props.hitSlop).toBeUndefined()
      expect(styleOf(row).minHeight).toBe(32)
    }
    expect(stopButtons(mounted)).toHaveLength(2)
    stopButtons(mounted).forEach(expectStopTarget)
    const label = groupLabel(mounted)
    expect(label.parent?.props.style).toMatchObject({ paddingTop: 4, paddingBottom: 4 })
    expect(styleOf(label).paddingBottom).toBe(2)
  })

  it('lets compact content grow with Dynamic Type and ellipsizes single-line fields', () => {
    windowWidth.value = 320
    const mounted = mount(
      monitoring({
        supportsTaskStop: true,
        children: [view('a', { state: 'waiting', description: 'A long agent task '.repeat(20) })]
      })
    )
    expand(mounted)
    const [row] = rows(mounted)
    const rowText = row!.find(
      (node) => String(node.type) === 'Text' && node.props.numberOfLines === 1
    )
    expect(rowText.props.ellipsizeMode).toBe('tail')
    expect(styleOf(rowText)).toMatchObject({ flex: 1, minWidth: 0, fontSize: 12 })
    for (const text of textNodes(header(mounted))) {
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
    const { stop, finish } = heldStop()
    const children = [view('a'), view('b', { stoppable: false })]
    const mounted = mount(monitoring({ supportsTaskStop: true, children }, { stop }))
    expand(mounted)
    expect(stopLabels(mounted)).toEqual(['Stop review a'])
    const button = stopButtons(mounted)[0]!
    press(button)
    press(button)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledWith('task-a')
    expect(stopDisabled(mounted)).toEqual([true])
    // Unconfirmed: the row is the verdict, so its Stop is offered again.
    await finish(UNCONFIRMED)
    expect(stopDisabled(mounted)).toEqual([false])
  })

  it('keeps a confirmed Stop held until its row leaves, and offers it again if the row comes back', async () => {
    const { stop, finish } = heldStop()
    const running = (children: AgentChildWorkView[]) =>
      monitoring({ supportsTaskStop: true, children }, { stop })
    const mounted = mount(running([view('a'), view('b')]))
    expand(mounted)
    pressStop(mounted)
    await finish(STOPPED)
    expect(stopDisabled(mounted)).toEqual([true, false])
    redraw(mounted, running([view('b')]))
    redraw(mounted, running([view('a'), view('b')]))
    expect(stopDisabled(mounted)).toEqual([false, false])
    pressStop(mounted)
    await finish(NOTHING_STOPPED)
    expect(stopDisabled(mounted)[0]).toBe(false)
  })

  it("offers Stop again on a helper's next run, which reuses the stopped run's row id", async () => {
    const { stop, finish } = heldStop()
    const running = (child: AgentChildWorkView) =>
      monitoring({ supportsTaskStop: true, children: [child] }, { stop })
    const mounted = mount(running(view('a')))
    expand(mounted)
    pressStop(mounted)
    await finish(STOPPED)
    expect(stopDisabled(mounted)).toEqual([true])
    // The helper's next run, with no render between: same provider id, a new invocation.
    redraw(mounted, running(view('a', { invocation: { invocationId: 'turn-2', generation: 2 } })))
    expect(stopDisabled(mounted)).toEqual([false])
  })

  it('stops a backgrounded Codex command by its own id, and offers none on the subagent beside it', () => {
    const stop = vi.fn(async () => REJECTED)
    const mounted = mount(
      monitoring(
        {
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
    expect(stopLabels(mounted)).toEqual(['Stop pnpm dev'])
    pressStop(mounted)
    expect(stop).toHaveBeenCalledWith('codex-command:exec-1')
  })

  it('stops a Grok background command and the Grok subagent beside it by their own ids', () => {
    const stop = vi.fn(async () => REJECTED)
    const mounted = mount(
      monitoring(
        {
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
    const labels = stopLabels(mounted)
    expect(labels).toEqual(
      expect.arrayContaining(['Stop Run the dev server', 'Stop Review the diff'])
    )
    expect(labels).not.toContain('Stop background tasks')
    pressStop(mounted, labels.indexOf('Stop Run the dev server'))
    expect(stop).toHaveBeenCalledWith('acp-task:01a10366')
  })

  it('offers Stop all only to a host with no per-row stop that still accepts one', async () => {
    const { stop, finish } = heldStop()
    const fallback = mount(monitoring({ children: [view('a')] }, { stop }))
    expand(fallback)
    expect(stopLabels(fallback)).toEqual(['Stop background tasks'])
    const button = stopButtons(fallback)[0]!
    expectStopTarget(button)
    press(button)
    press(button)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledWith(undefined)
    expect(stopDisabled(fallback)).toEqual([true])
    await finish(STOPPED)
    expect(stopDisabled(fallback)).toEqual([false])
    const none = mount(monitoring({ supportsStopAll: false, children: [view('a')] }))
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
    expect(headerLabel(mounted)).toBe('2 agents — 1 working, 1 waiting')
    expand(mounted)
    expect(rows(mounted).map(textOf)).toEqual([
      'Background agent1s',
      'Background agent · needs approval1s'
    ])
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
    expect(rows(mounted).map(textOf)).toEqual(['review a · Agent900 · 35s'])
  })

  it('cuts the header off on one line on the smallest phones, never wrapping it', () => {
    windowWidth.value = 320
    const mounted = mount(
      tasksFor({
        state: 'monitoring',
        children: [view('a'), view('b', { state: 'waiting' }), view('c', { state: 'unverifiable' })]
      })
    )
    const texts = textNodes(header(mounted))
    expect(texts.length).toBeGreaterThan(0)
    expect(texts.map((text) => [text.props.numberOfLines, text.props.ellipsizeMode])).toEqual(
      texts.map(() => [1, 'tail'])
    )
  })

  it('claims no live work once the stream is lost', () => {
    const mounted = mount(
      tasksFor({ state: 'monitoring', children: [view('a'), view('b')] }, { streamLive: false })
    )
    expect(headerLabel(mounted)).toBe('2 agents with status unavailable')
    expand(mounted)
    const dots = mounted.root.findAll((node) => String(node.type) === 'AgentStateDot')
    expect(dots.map((dot) => dot.props.state)).toEqual(['unverifiable', 'unverifiable'])
    expect(textOf(mounted.root)).toContain('review a · No update in 0m')
  })
})

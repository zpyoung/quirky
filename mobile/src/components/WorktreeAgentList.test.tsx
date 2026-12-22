import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearDisclosuresForTests } from '../worktree/agent-child-disclosure'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/runtime-types'
import { mountTreeAsync } from '../test-support/mounted-react'
import { WorktreeAgentList } from './WorktreeAgentList'

// Disclosures persist in a module cache across list remounts; isolate each test.
beforeEach(clearDisclosuresForTests)

vi.mock('./AgentStateDot', () => ({ AgentStateDot: () => null }))
vi.mock('./MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
const { useSharedNow } = vi.hoisted(() => ({ useSharedNow: vi.fn(() => 120_100) }))
vi.mock('../hooks/use-now', () => ({ useSharedNow }))

type ListProps = React.ComponentProps<typeof WorktreeAgentList>

const renderList = (props: ListProps) => mountTreeAsync(createElement(WorktreeAgentList, props))

const agentRows = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => node.props.agent !== undefined)

const pressables = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => String(node.type) === 'Pressable')

const lastText = (row: ReactTestInstance) =>
  row.findAll((node) => String(node.type) === 'Text').at(-1)?.props.children

async function pressByLabel(renderer: ReactTestRenderer, label: string) {
  const toggle = pressables(renderer).find((node) => node.props.accessibilityLabel === label)
  await act(async () => toggle!.props.onPress({ stopPropagation: vi.fn() }))
}

const pressRow = (row: ReactTestInstance, stopPropagation: () => void) =>
  act(async () =>
    row.find((node) => String(node.type) === 'Pressable').props.onPress({ stopPropagation })
  )

function agent(paneKey: string, parentPaneKey: string | null = null): RuntimeWorktreeAgentRow {
  return {
    paneKey,
    parentPaneKey,
    state: 'working',
    agentType: 'codex',
    prompt: `Prompt ${paneKey}`,
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1_000,
    updatedAt: 1_000
  }
}

describe('WorktreeAgentList', () => {
  afterEach(() => {
    useSharedNow.mockReset()
  })

  it.each([
    [100, '2m'],
    [0, '']
  ] as const)('collapses agents and shows child age %s as %s', async (startedAt, age) => {
    const stopPropagation = vi.fn()
    const onAgentPress = vi.fn()
    const renderer = await renderList({
      agents: [
        {
          ...agent('agent-1'),
          subagentObservation: 'live',
          children: [
            {
              id: 'child',
              kind: 'agent',
              name: 'Review tests',
              state: 'working',
              membership: 'live',
              firstObservedAt: startedAt,
              observedAt: 900,
              stoppable: false,
              invocation: { invocationId: 'spawn', generation: 1 }
            }
          ],
          subagents: [{ id: 'obsolete', state: 'working', startedAt: 1 }]
        },
        agent('agent-2'),
        agent('agent-3')
      ],
      unvisited: false,
      statusLive: true,
      onAgentPress
    })

    expect(pressables(renderer)).toHaveLength(1)
    const summary = pressables(renderer)[0]!
    expect(summary.props.accessibilityLabel).toBe('Expand 3 agents')
    expect(summary.props.accessibilityState).toEqual({ expanded: false })
    expect(agentRows(renderer)).toHaveLength(0)

    await act(async () => summary.props.onPress({ stopPropagation }))

    expect(stopPropagation).toHaveBeenCalledTimes(1)
    expect(summary.props.accessibilityLabel).toBe('Collapse 3 agents')
    expect(agentRows(renderer)).toHaveLength(3)
    await pressByLabel(renderer, 'Show 1 child agent')
    const rows = agentRows(renderer)
    expect(rows).toHaveLength(4)
    expect(rows[1].props.depth).toBe(1)
    expect(rows[1].props.agent.paneKey).toBe('agent-1')
    expect(rows[1].props.childRow).toMatchObject({
      id: 'child',
      name: 'Review tests',
      displayState: 'working'
    })
    await pressRow(rows[1], stopPropagation)
    expect(onAgentPress).toHaveBeenCalledWith('agent-1')
    expect(lastText(rows[0])).toBe('1m')
    expect(lastText(rows[1])).toBe(age)
  })

  it("shows every agent row with no summary under the desktop's Full list layout", async () => {
    const onAgentPress = vi.fn()
    const renderer = await renderList({
      agents: [
        {
          ...agent('agent-1'),
          subagentObservation: 'live',
          subagents: [{ id: 'child', state: 'working', startedAt: 1_000 }]
        },
        agent('agent-2'),
        agent('agent-3')
      ],
      unvisited: false,
      fullList: true,
      statusLive: true,
      onAgentPress
    })
    await pressByLabel(renderer, 'Show 1 child agent')
    const rows = agentRows(renderer)
    expect(rows).toHaveLength(4)
    expect(rows[1].props.childRow.id).toBe('child')
    await pressRow(rows[1], vi.fn())
    expect(onAgentPress).toHaveBeenCalledWith('agent-1')
  })

  it('keeps a single agent visible without a redundant disclosure control', async () => {
    const renderer = await renderList({
      agents: [agent('agent-1')],
      unvisited: false
    })

    expect(pressables(renderer)).toHaveLength(0)
    expect(agentRows(renderer)).toHaveLength(1)
  })

  it('summarizes lineage by root agents like desktop', async () => {
    const renderer = await renderList({
      agents: [agent('parent-1'), agent('child-1', 'parent-1'), agent('parent-2')],
      unvisited: false
    })

    expect(pressables(renderer).map((node) => node.props.accessibilityLabel)).toEqual([
      'Expand 2 agents'
    ])
  })

  it('folds two or more idle children behind one row once the parent is expanded', async () => {
    const now = 24 * 60 * 60_000
    useSharedNow.mockReturnValue(now)
    const fresh = (paneKey: string, parent?: string) => ({
      ...agent(paneKey, parent),
      updatedAt: now
    })
    // Silent rows without a live PTY decay to idle.
    const idle = (paneKey: string) => agent(paneKey, 'parent')
    const listProps = () => ({
      agents: [fresh('parent'), fresh('busy', 'parent'), idle('idle-1'), idle('idle-2')],
      unvisited: false
    })
    let renderer = await renderList(listProps())
    const paneKeys = () =>
      renderer.root
        .findAll((node) => node.props.agent !== undefined && node.props.depth !== undefined)
        .map((node) => node.props.agent.paneKey)

    expect(paneKeys()).toEqual(['parent'])
    await pressByLabel(renderer, 'Show 3 child agents')
    expect(paneKeys()).toEqual(['parent', 'busy'])
    await pressByLabel(renderer, 'Show 2 idle child agents')
    expect(paneKeys()).toEqual(['parent', 'busy', 'idle-1', 'idle-2'])

    // Scrolling the workspace list remounts cards; the user's disclosures must survive.
    act(() => renderer.unmount())
    renderer = await renderList(listProps())
    expect(paneKeys()).toEqual(['parent', 'busy', 'idle-1', 'idle-2'])
  })
})

import {
  createElement,
  Fragment,
  useState,
  type ComponentProps,
  type Dispatch,
  type SetStateAction
} from 'react'
import { Text } from 'react-native'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/runtime-types'
import { mountTreeAsync } from '../test-support/mounted-react'
import { WorktreeAgentRow } from './WorktreeAgentRow'
import type { Worktree } from '../worktree/workspace-list-types'
import { WorktreeListRow } from './WorktreeListRow'
import {
  DEFAULT_WORKTREE_CARD_PROPERTIES,
  getWorktreeCardDetails,
  type WorktreeCardDetails
} from '../../../src/shared/worktree/card-properties'

const { agentSpinnerRender, agentStateDotRender, metaGlyphsRender } = vi.hoisted(() => ({
  agentSpinnerRender: vi.fn(),
  agentStateDotRender: vi.fn(),
  metaGlyphsRender: vi.fn()
}))

vi.mock('./AgentSpinner', () => ({
  AgentSpinner: (props: unknown) => {
    agentSpinnerRender(props)
    return null
  }
}))
vi.mock('./AgentStateDot', () => ({
  AgentStateDot: (props: unknown) => {
    agentStateDotRender(props)
    return null
  }
}))
vi.mock('./MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('./MobileRepoIcon', () => ({ MobileRepoIcon: () => null }))
vi.mock('./WorktreeAgentList', () => ({ WorktreeAgentList: () => null }))
vi.mock('./WorktreeMetaGlyphs', () => ({
  prStateColor: () => '#000000',
  WorktreeMetaGlyphs: (props: unknown) => {
    metaGlyphsRender(props)
    return null
  }
}))

type TestItem = Worktree & { status: NonNullable<Worktree['status']> }

const stableRepoIcon = { type: 'emoji', emoji: 'o' } as const
const noop = () => undefined
let updateSibling: Dispatch<SetStateAction<number>> = noop

const detailsFor = (compactWorktreeCards: boolean, newCardStyle: boolean) =>
  getWorktreeCardDetails(DEFAULT_WORKTREE_CARD_PROPERTIES, { compactWorktreeCards, newCardStyle })
const ALL_DETAILS = detailsFor(false, false)
const COMPACT = detailsFor(true, false)
const NEW_CARD_STYLE = detailsFor(false, true)
const STATUS_AND_UNREAD_ONLY = getWorktreeCardDetails(['status', 'unread'], {
  compactWorktreeCards: false,
  newCardStyle: false
})

type RowProps = ComponentProps<typeof WorktreeListRow>

function listRow(item: TestItem, props: Partial<RowProps> = {}) {
  return createElement(WorktreeListRow, {
    item,
    isReadOnly: false,
    repoColor: '#000000',
    cardDetails: ALL_DETAILS,
    agentActivityDisplayMode: 'compact',
    status: item.status,
    onPress: noop,
    ...props
  })
}

type HarnessProps = { item?: TestItem; cardDetails?: WorktreeCardDetails; hideRepo?: boolean }

// Sibling state changes re-render the harness without changing the row's props,
// exercising the row's React.memo bailout.
function ListRowHarness({ item = baseItem, cardDetails, hideRepo = false }: HarnessProps) {
  const [sibling, setSibling] = useState(0)
  updateSibling = setSibling
  return createElement(
    Fragment,
    null,
    createElement(Text, null, sibling),
    listRow(item, {
      repoIcon: stableRepoIcon,
      hideRepo,
      cardDetails: cardDetails ?? ALL_DETAILS,
      onLongPress: noop,
      onToggleLineage: noop
    })
  )
}

const ofType = (renderer: ReactTestRenderer, type: string) =>
  renderer.root.findAll((node) => String(node.type) === type)
const labelled = (renderer: ReactTestRenderer, label: string) =>
  renderer.root.findAll((node) => node.props.accessibilityLabel === label)
const textChildren = (renderer: ReactTestRenderer) =>
  ofType(renderer, 'Text').map((node) => node.props.children)

async function mountHarness(props: HarnessProps = {}) {
  const renderer = await mountTreeAsync(createElement(ListRowHarness, props))
  return {
    rerender: (next: HarnessProps = {}) =>
      act(async () => renderer.update(createElement(ListRowHarness, next))),
    texts: () =>
      textChildren(renderer)
        .flat()
        .filter((child): child is string => typeof child === 'string'),
    joinedTexts: () => textChildren(renderer).map((children) => [children].flat().join('')),
    ofType: (type: string) => ofType(renderer, type),
    labelled: (label: string) => labelled(renderer, label),
    textNode: (children: string) =>
      ofType(renderer, 'Text').find((node) => node.props.children === children)
  }
}

function agent(overrides: Partial<RuntimeWorktreeAgentRow> = {}): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'agent-1',
    parentPaneKey: null,
    state: 'working',
    agentType: null,
    prompt: 'Fix the list',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

function agentRow(rowAgent: RuntimeWorktreeAgentRow, now = 2_000) {
  return createElement(WorktreeAgentRow, { agent: rowAgent, depth: 0, now, unvisited: false })
}

const baseItem: TestItem = {
  worktreeId: 'worktree-1',
  repoId: 'repo-1',
  repo: 'quirky',
  path: 'mobile-list',
  hasAttachedPty: true,
  isPinned: false,
  branch: 'feature/mobile-list',
  displayName: 'mobile-list',
  liveTerminalCount: 1,
  unread: false,
  linkedPR: null,
  agents: [agent()],
  status: 'active',
  lastOutputAt: 1_000
}

describe('memoized worktree rows', () => {
  beforeEach(() => {
    agentSpinnerRender.mockClear()
    agentStateDotRender.mockClear()
    metaGlyphsRender.mockClear()
  })

  it.each([false, true])('names the owner once (Project mode: %s)', async (hideRepo) => {
    const item: TestItem = { ...baseItem, showProjectName: true, lineageDepth: 1 }
    const renderer = await mountTreeAsync(listRow(item, { hideRepo }))
    const ownerNames = textChildren(renderer).filter((text) => text === baseItem.repo)
    expect(ownerNames).toEqual([baseItem.repo])
  })

  it('skips an unrelated parent render but updates for live item fields', async () => {
    const view = await mountHarness({ item: baseItem })
    expect(agentSpinnerRender).toHaveBeenCalledTimes(1)

    await act(async () => updateSibling((value) => value + 1))
    expect(agentSpinnerRender).toHaveBeenCalledTimes(1)

    let expectedRenders = 1
    const liveUpdates: TestItem[] = [
      { ...baseItem, unread: true },
      { ...baseItem, lastOutputAt: 2_000 },
      { ...baseItem, agents: [agent({ state: 'waiting', updatedAt: 2_000 })] },
      { ...baseItem, status: 'working' }
    ]
    for (const liveUpdate of liveUpdates) {
      await view.rerender({ item: liveUpdate })
      expect(agentSpinnerRender).toHaveBeenCalledTimes(++expectedRenders)
      await view.rerender({ item: baseItem })
      expect(agentSpinnerRender).toHaveBeenCalledTimes(++expectedRenders)
    }
  })

  it('skips a value-equal item and re-renders for callbacks and nested agent fields', async () => {
    const row = (item: TestItem, onPress = noop) =>
      listRow(item, {
        repoIcon: { type: 'emoji', emoji: 'o' },
        // A fresh but equal details object each render, as a parent re-render makes.
        cardDetails: { ...ALL_DETAILS },
        onPress
      })
    const renderer = await mountTreeAsync(row(baseItem))
    expect(agentSpinnerRender).toHaveBeenCalledTimes(1)

    // A fresh parse of the same row, with a fresh repo icon object, is not a change.
    await act(async () => renderer.update(row(structuredClone(baseItem))))
    expect(agentSpinnerRender).toHaveBeenCalledTimes(1)

    const nestedChange = structuredClone(baseItem)
    nestedChange.agents![0]!.lastAssistantMessage = 'Tests pass'
    await act(async () => renderer.update(row(nestedChange)))
    expect(agentSpinnerRender).toHaveBeenCalledTimes(2)

    await act(async () => renderer.update(row(nestedChange, () => undefined)))
    expect(agentSpinnerRender).toHaveBeenCalledTimes(3)
  })

  it('memoizes agent rows without hiding agent updates', async () => {
    const firstAgent = agent()
    const renderer = await mountTreeAsync(agentRow(firstAgent))
    expect(agentStateDotRender).toHaveBeenCalledTimes(1)

    await act(async () => renderer.update(agentRow(firstAgent)))
    expect(agentStateDotRender).toHaveBeenCalledTimes(1)

    const monitoring = agent({ state: 'working', workingMode: 'monitoring', updatedAt: 2_000 })
    await act(async () => renderer.update(agentRow(monitoring)))
    expect(agentStateDotRender).toHaveBeenCalledTimes(2)
    expect(agentStateDotRender).toHaveBeenLastCalledWith({ state: 'monitoring' })
  })

  it('shows how long a silent agent row has gone without an update, keeping its task', async () => {
    const minute = 60_000
    const silent = agent({ stateStartedAt: 0, updatedAt: 200 * minute, hasLivePty: true })
    const renderer = await mountTreeAsync(agentRow(silent, 240 * minute))
    expect(textChildren(renderer)).toEqual(
      expect.arrayContaining(['Fix the list', 'No update in 40m'])
    )
  })

  it('passes workspace monitoring mode to the status indicator', async () => {
    await mountHarness({ item: { ...baseItem, status: 'working', workingMode: 'monitoring' } })

    expect(agentSpinnerRender).toHaveBeenLastCalledWith({
      status: 'working',
      workingMode: 'monitoring'
    })
  })

  it('names the host with a glyph that matches the host kind', async () => {
    const remote: TestItem = { ...baseItem, hostId: 'ssh:ssh-1', hostContextLabel: 'openclaw' }
    const view = await mountHarness({ item: remote })
    expect(view.texts()).toContain('openclaw')
    expect(view.texts().some((text) => text.includes('Disconnected'))).toBe(false)
    expect(view.ofType('Server')).toHaveLength(1)

    await view.rerender({ item: { ...remote, hostContextHealthLabel: 'Disconnected' } })
    // Separate nodes: the name truncates while the health word stays whole.
    expect(view.texts()).toEqual(expect.arrayContaining(['openclaw', '· Disconnected']))
    expect([view.textNode('· Disconnected')?.props.style].flat()).toContainEqual({ flexShrink: 0 })
    expect(view.labelled('openclaw, Disconnected')).toHaveLength(1)
    expect(view.ofType('Monitor')).toHaveLength(0)

    await view.rerender({ item: { ...baseItem, hostContextLabel: 'Local Mac' } })
    expect(view.texts()).toContain('Local Mac')
    expect(view.ofType('Monitor')).toHaveLength(1)

    await view.rerender({ item: baseItem })
    expect(view.texts()).not.toContain('Local Mac')
    expect(view.ofType('Monitor')).toHaveLength(0)
  })

  it("leaves out the PR, host and agents the desktop's card properties turn off", async () => {
    const item: TestItem = {
      ...baseItem,
      hostId: 'ssh:ssh-1',
      hostContextLabel: 'openclaw',
      linkedPR: { number: 7, state: 'open' }
    }
    const view = await mountHarness({ item })
    const shown = () => ({
      pr: view.ofType('GitPullRequest').length,
      host: view.ofType('Server').length
    })
    expect(shown()).toEqual({ pr: 1, host: 1 })

    await view.rerender({ item, cardDetails: STATUS_AND_UNREAD_ONLY })
    expect(shown()).toEqual({ pr: 0, host: 0 })
  })

  describe('Compact', () => {
    it('moves the repo into a title chip and drops the branch line, as the desktop does', async () => {
      const view = await mountHarness()
      expect(view.texts()).toEqual(expect.arrayContaining(['quirky', 'feature/mobile-list']))
      expect(view.labelled('Project quirky')).toHaveLength(0)

      await view.rerender({ cardDetails: COMPACT })
      expect(view.texts()).not.toContain('quirky')
      expect(view.texts()).not.toContain('feature/mobile-list')
      expect(view.texts()).toContain('mobile-list')
      expect(view.labelled('Project quirky')).toHaveLength(1)
    })

    it('drops the host and child badges with the meta row, keeping a remote host glyph', async () => {
      const item: TestItem = {
        ...baseItem,
        hostId: 'ssh:ssh-1',
        hostContextLabel: 'openclaw',
        lineageDepth: 1
      }
      const view = await mountHarness({ item })
      expect(view.texts()).toEqual(expect.arrayContaining(['openclaw', 'Child']))

      await view.rerender({ item, cardDetails: COMPACT })
      expect(view.texts()).not.toContain('openclaw')
      expect(view.texts()).not.toContain('Child')
      expect(view.ofType('Server')).toHaveLength(1)
      expect(view.labelled('openclaw')).toHaveLength(1)

      // A remote row with no host label still gets the glyph, named generically.
      await view.rerender({
        item: { ...item, hostContextLabel: undefined },
        cardDetails: COMPACT
      })
      expect(view.ofType('Server')).toHaveLength(1)
      expect(view.labelled('Remote host')).toHaveLength(1)

      // An older host's row carries only the resolved host the label pass stamped.
      await view.rerender({
        item: { ...item, hostId: undefined, hostContextHostId: 'ssh:ssh-1' },
        cardDetails: COMPACT
      })
      expect(view.ofType('Server')).toHaveLength(1)

      // The new card style keeps the host badge in its meta row: one server icon, the badge's.
      await view.rerender({ item, cardDetails: NEW_CARD_STYLE })
      expect(view.ofType('Server')).toHaveLength(1)
      expect(view.texts()).toContain('openclaw')

      // Local rows get no glyph, as the desktop shows none for local projects.
      await view.rerender({ item: { ...item, hostId: 'local' }, cardDetails: COMPACT })
      expect(view.ofType('Server')).toHaveLength(0)
      expect(view.ofType('Monitor')).toHaveLength(0)
    })

    it('leaves the chip out when the list is grouped by repo or the row is a folder', async () => {
      const view = await mountHarness({ cardDetails: COMPACT, hideRepo: true })
      expect(view.labelled('Project quirky')).toHaveLength(0)

      await view.rerender({
        cardDetails: COMPACT,
        item: { ...baseItem, workspaceKind: 'folder-workspace' }
      })
      expect(view.labelled('Project quirky')).toHaveLength(0)
      expect(view.texts()).toContain('Folder')
    })

    it('keeps the PR badge next to the repo chip', async () => {
      const view = await mountHarness({
        cardDetails: COMPACT,
        item: { ...baseItem, linkedPR: { number: 7, state: 'open' } }
      })
      expect(view.labelled('Project quirky')).toHaveLength(1)
      expect(view.ofType('GitPullRequest')).toHaveLength(1)
      expect(view.joinedTexts()).toContain('#7')
    })

    it('uses the chip under the new card style but keeps the branch line', async () => {
      const view = await mountHarness({ cardDetails: NEW_CARD_STYLE })
      expect(view.labelled('Project quirky')).toHaveLength(1)
      expect(view.texts()).not.toContain('quirky')
      expect(view.texts()).toContain('feature/mobile-list')
    })
  })

  it('passes the Jira, automation and CLI facts the card properties show', async () => {
    const item: TestItem = {
      ...baseItem,
      automationCreated: true,
      cliCreated: true,
      linkedItems: [{ provider: 'jira', type: 'issue', number: 12, jiraIdentifier: 'QUIRKY-12' }]
    }
    const lastPresence = () => metaGlyphsRender.mock.lastCall?.[0].presence
    const view = await mountHarness({ item })
    expect(lastPresence()).toMatchObject({ jira: true, automation: true, cli: true })

    await view.rerender({ item, cardDetails: STATUS_AND_UNREAD_ONLY })
    expect(lastPresence()).toMatchObject({ jira: false, automation: false, cli: false })
  })

  it.each([
    { children: undefined, copy: null },
    { children: 0, copy: null },
    { children: 1, copy: '1 child' },
    { children: 2, copy: '2 children' }
  ])('offers the lineage toggle only with children: $children', async ({ children, copy }) => {
    const row = await mountHarness({ item: { ...baseItem, lineageChildCount: children } })
    expect(row.joinedTexts().filter((text) => /child/.test(text))).toEqual(copy ? [copy] : [])
    expect(row.ofType('GitBranch')).toHaveLength(copy ? 1 : 0)
  })
})

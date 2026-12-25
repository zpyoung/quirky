import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import {
  makeCreatedAgentWorktree,
  seedAlreadyActiveWorktree
} from '@/lib/worktree-activation-created-agent.test-fixture'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import type { NeedsYouHostRef } from '@/store/slices/needs-you/needs-you-host-state'
import type { InboxItem } from '../../../../shared/avatar/avatar-types'
import { needsYouItemView } from '../../../../shared/needs-you/needs-you-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../../shared/structured-agent-session-projection'
import type { Tab } from '../../../../shared/tab-types'
import type * as runtimeRpcClient from '@/runtime/runtime-rpc-client'
import { attachPanelNavigation } from '@/lib/plugin-panel-navigation'
import { holdKeyOf } from '../../../../shared/avatar/avatar-hold-keys'

const mocks = vi.hoisted(() => ({ callRuntimeRpc: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof runtimeRpcClient>()),
  callRuntimeRpc: mocks.callRuntimeRpc
}))

import { goToNeedsYouSource } from './needs-you-navigation'

const initialState = useAppStore.getState()
const initialPlugins = usePluginPanelsStore.getState()
const worktree = makeCreatedAgentWorktree()
const LOCAL: NeedsYouHostRef = { hostKey: 'local', environmentId: null, label: 'This computer' }
const REMOTE: NeedsYouHostRef = {
  hostKey: 'runtime:build-box',
  environmentId: 'build-box',
  label: 'build-box'
}

function entry(overrides: Partial<InboxItem>, host = LOCAL): NeedsYouEntry {
  const item = needsYouItemView({
    id: 'item-1',
    kind: 'chat-prompt',
    source: { kind: 'chat-question', id: 'session-1', worktreeId: worktree.id },
    originalText: 'Which one?',
    floor: null,
    blocked: true,
    informational: false,
    holdKey: 'chat-prompt:session-1:question-1',
    directNotice: null,
    hostId: host.hostKey,
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  })
  return { key: `${host.hostKey}:${item.id}`, host, item, legacyAsk: null }
}

function chatTab(host = LOCAL): Tab {
  return {
    id: structuredAgentSessionTabId('session-1'),
    entityId: 'session-1',
    worktreeId: worktree.id,
    groupId: 'chat-group',
    executionHostId: host.hostKey,
    contentType: 'agent-session',
    label: 'The chat asking a question',
    customLabel: null,
    color: null,
    sortOrder: 1,
    createdAt: 1
  }
}

beforeEach(() => {
  seedAlreadyActiveWorktree(worktree)
  useAppStore.setState({ prefetchWorkItems: vi.fn() })
  mocks.callRuntimeRpc.mockClear()
})

afterEach(() => {
  useAppStore.setState(initialState, true)
  usePluginPanelsStore.setState(initialPlugins, true)
  vi.restoreAllMocks()
})

describe('Needs you source navigation', () => {
  it.each(
    [LOCAL, REMOTE].flatMap((host) =>
      (['chat-prompt', 'finished', 'failed'] as const).map((kind) => ({ host, kind }))
    )
  )('opens $kind in its exact chat rather than a terminal on $host.hostKey', ({ host, kind }) => {
    const tab = chatTab(host)
    const state = useAppStore.getState()
    useAppStore.setState({
      activeView: 'settings',
      activeWorktreeId: null,
      repos: state.repos.map((repo) => ({ ...repo, executionHostId: host.hostKey })),
      worktreesByRepo: { [worktree.repoId]: [{ ...worktree, hostId: host.hostKey }] },
      unifiedTabsByWorktree: {
        [worktree.id]: [...state.unifiedTabsByWorktree[worktree.id], tab]
      },
      groupsByWorktree: {
        [worktree.id]: [
          ...state.groupsByWorktree[worktree.id],
          { id: tab.groupId, worktreeId: worktree.id, activeTabId: tab.id, tabOrder: [tab.id] }
        ]
      }
    })
    const prompt = entry(
      {
        kind,
        source: {
          kind: kind === 'chat-prompt' ? 'chat-question' : 'agent-session',
          id: tab.entityId,
          worktreeId: worktree.id
        },
        origin: {
          projectLabel: 'repo',
          workspaceLabel: 'feature',
          workspaceKind: 'git',
          worktreeId: worktree.id,
          paneKey:
            kind === 'chat-prompt' ? structuredAgentSessionPaneKey(tab.id, tab.entityId) : null,
          workstreamId: null,
          workstreamLabel: null,
          loopLabel: null,
          agentLabel: 'Claude'
        }
      },
      host
    )

    expect(goToNeedsYouSource(prompt)).toBe(true)

    const opened = useAppStore.getState()
    expect(opened.activeView).toBe('terminal')
    expect(opened.activeWorktreeId).toBe(worktree.id)
    expect(opened.activeTabTypeByWorktree[worktree.id]).toBe('agent-session')
    expect(opened.activeGroupIdByWorktree[worktree.id]).toBe(tab.groupId)
    expect(
      opened.groupsByWorktree[worktree.id].find((group) => group.id === tab.groupId)?.activeTabId
    ).toBe(tab.id)
    expect(opened.tabsByWorktree[worktree.id]).toHaveLength(1)
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
      host.environmentId
        ? { kind: 'environment', environmentId: host.environmentId }
        : { kind: 'local' },
      'session.tabs.activate',
      { worktree: `id:${worktree.id}`, tabId: 'agent-session:session-1' }
    )
  })

  it('does not substitute a local chat with the same identity for a remote chat', () => {
    const state = useAppStore.getState()
    useAppStore.setState({
      activeView: 'settings',
      activeWorktreeId: null,
      repos: state.repos.map((repo) => ({ ...repo, executionHostId: REMOTE.hostKey })),
      worktreesByRepo: { [worktree.repoId]: [{ ...worktree, hostId: REMOTE.hostKey }] },
      unifiedTabsByWorktree: { [worktree.id]: [chatTab()] }
    })

    expect(goToNeedsYouSource(entry({}, REMOTE))).toBe(true)

    const opened = useAppStore.getState()
    expect(opened.activeView).toBe('terminal')
    expect(opened.activeWorktreeId).toBe(worktree.id)
    expect(opened.activeWorkspaceExecutionHostId).toBe(REMOTE.hostKey)
    expect(opened.activeTabTypeByWorktree[worktree.id]).toBe('terminal')
    expect(opened.activeTabIdByWorktree[worktree.id]).not.toBe(chatTab().id)
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'session.tabs.activate',
      expect.anything()
    )
  })

  it.each([LOCAL, REMOTE])(
    'opens the workspace when chat tabs are not mirrored on $hostKey',
    (host) => {
      const state = useAppStore.getState()
      useAppStore.setState({
        activeView: 'settings',
        activeWorktreeId: null,
        repos: state.repos.map((repo) => ({ ...repo, executionHostId: host.hostKey })),
        worktreesByRepo: { [worktree.repoId]: [{ ...worktree, hostId: host.hostKey }] }
      })

      expect(goToNeedsYouSource(entry({}, host))).toBe(true)

      const opened = useAppStore.getState()
      expect(opened.activeView).toBe('terminal')
      expect(opened.activeWorktreeId).toBe(worktree.id)
      expect(opened.activeWorkspaceExecutionHostId).toBe(host.hostKey)
      expect(opened.activeTabTypeByWorktree[worktree.id]).toBe('terminal')
      expect(mocks.callRuntimeRpc).not.toHaveBeenCalledWith(
        expect.anything(),
        'session.tabs.activate',
        expect.anything()
      )
    }
  )

  it('does not open a local workspace in place of a remote workspace with missing chat tabs', () => {
    useAppStore.setState({ activeView: 'settings', activeWorktreeId: null })

    expect(goToNeedsYouSource(entry({}, REMOTE))).toBe(false)
    expect(useAppStore.getState().activeView).toBe('settings')
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('does not open a remote workspace in place of a local workspace with missing chat tabs', () => {
    const state = useAppStore.getState()
    useAppStore.setState({
      activeView: 'settings',
      activeWorktreeId: null,
      repos: state.repos.map((repo) => ({ ...repo, executionHostId: REMOTE.hostKey })),
      worktreesByRepo: { [worktree.repoId]: [{ ...worktree, hostId: REMOTE.hostKey }] }
    })

    expect(goToNeedsYouSource(entry({}))).toBe(false)
    expect(useAppStore.getState().activeView).toBe('settings')
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it.each([
    ['pr-ready', 'conversation', 'open'],
    ['pr-merged', 'conversation', 'merged'],
    ['ci-failing', 'checks', 'open']
  ] as const)('opens the full PR page for %s', (kind, initialTab, expectedState) => {
    const update = entry({
      kind,
      source: { kind: 'pull-request', id: '35', repoId: worktree.repoId, worktreeId: worktree.id },
      context: [
        'Hide stores from future searches',
        ...(kind === 'pr-ready'
          ? ["Agent reviews aren't checked here. Read the review before merging."]
          : []),
        'https://github.com/owner/shop/pull/35'
      ].join('\n')
    })

    expect(goToNeedsYouSource(update)).toBe(true)

    const opened = useAppStore.getState()
    expect(opened.activeView).toBe('tasks')
    expect(opened.taskPageData.openGitHubInitialTab).toBe(initialTab)
    expect(opened.taskPageData.openGitHubWorkItem).toMatchObject({
      type: 'pr',
      number: 35,
      title: 'Hide stores from future searches',
      state: expectedState,
      url: 'https://github.com/owner/shop/pull/35',
      repoId: worktree.repoId,
      repoHostId: 'local'
    })
    expect(opened.tabsByWorktree[worktree.id]).toHaveLength(1)
  })

  it('keeps a remote PR host and URL even after its workspace disappears', () => {
    useAppStore.setState({
      repos: useAppStore
        .getState()
        .repos.map((repo) => ({ ...repo, executionHostId: REMOTE.hostKey })),
      worktreesByRepo: {},
      prCache: {}
    })
    const update = entry(
      {
        kind: 'pr-ready',
        source: {
          kind: 'pull-request',
          id: '35',
          repoId: worktree.repoId,
          worktreeId: worktree.id
        },
        context: 'Hide stores\nhttps://github.example.com/owner/shop/pull/35'
      },
      REMOTE
    )

    expect(goToNeedsYouSource(update)).toBe(true)
    expect(useAppStore.getState().taskPageData.openGitHubWorkItem).toMatchObject({
      number: 35,
      url: 'https://github.example.com/owner/shop/pull/35',
      repoHostId: REMOTE.hostKey
    })
  })

  it('falls back to Checks when the PR repository is unknown', () => {
    const update = entry({
      kind: 'pr-ready',
      source: { kind: 'pull-request', id: '35', repoId: 'missing-repo', worktreeId: worktree.id },
      context: 'Hide stores\nhttps://github.com/owner/shop/pull/35'
    })

    expect(goToNeedsYouSource(update)).toBe(true)
    expect(useAppStore.getState().activeView).toBe('terminal')
    expect(useAppStore.getState().rightSidebarTab).toBe('checks')
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
  })

  it('returns false when neither the PR repository nor its workspace can be opened', () => {
    useAppStore.setState({ activeView: 'settings', repos: [], worktreesByRepo: {} })
    const update = entry({
      kind: 'pr-ready',
      source: { kind: 'pull-request', id: '35', repoId: worktree.repoId, worktreeId: worktree.id },
      context: 'Hide stores\nhttps://github.com/owner/shop/pull/35'
    })

    expect(goToNeedsYouSource(update)).toBe(false)
    expect(useAppStore.getState().activeView).toBe('settings')
  })

  it('keeps the Checks fallback for an older PR item without a URL', () => {
    const update = entry({
      kind: 'pr-ready',
      source: { kind: 'pull-request', id: '35', worktreeId: worktree.id }
    })

    expect(goToNeedsYouSource(update)).toBe(true)
    expect(useAppStore.getState().activeView).toBe('terminal')
    expect(useAppStore.getState().rightSidebarTab).toBe('checks')
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
  })

  describe('a workstream question', () => {
    const WORKSTREAMS_TAB = 'plugin:quirky.workstreams/workstreams'
    // the question from the report, raised by the Workstreams plugin with no pane or worktree
    const question =
      'What should the week page compare with last week? A) change counts, total and per repo (recommended). B) total and per repo, plus by category. C) one total line per week. (I could not read WRK2-11: the tracker returned scope_denied.'
    const workstreams: PluginHostListEntry = {
      pluginKey: 'quirky.workstreams',
      consentFingerprint: 'sha256-consent',
      name: 'Workstreams',
      version: '1.0.0',
      publisher: 'quirky',
      status: 'running',
      needsReconsent: false,
      generation: 'gen-1',
      isDev: false,
      official: true,
      bundled: true,
      capabilities: [],
      panels: [
        { id: 'workstreams', title: 'Workstreams', location: 'main', tabKey: WORKSTREAMS_TAB }
      ],
      commands: [],
      hasWorker: true,
      restarts: 0,
      source: {
        kind: 'bundled',
        reference: 'bundled:quirky.workstreams',
        resolvedCommit: null,
        contentHash: 'sha256-content'
      }
    }

    function workstreamQuestion(host = LOCAL): NeedsYouEntry {
      const holdKey = `plugin-approval:${host.hostKey}:quirky.workstreams:project:digest:corr-1`
      return entry(
        {
          kind: 'workstream-decision',
          source: { kind: 'plugin-choice', id: holdKey },
          holdKey,
          title: question.slice(0, 200),
          context: question,
          originalText: question,
          answerOptions: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
            { id: 'c', label: 'C' }
          ],
          origin: {
            projectLabel: 'workday-digest-service',
            workspaceLabel: 'Workstreams',
            workspaceKind: null,
            worktreeId: null,
            paneKey: null,
            workstreamId: null,
            workstreamLabel: null,
            loopLabel: null,
            agentLabel: null
          }
        },
        host
      )
    }

    function workstreamsTabs() {
      return (useAppStore.getState().unifiedTabsByWorktree[worktree.id] ?? []).filter(
        (tab) => tab.contentType === 'plugin' && tab.entityId === WORKSTREAMS_TAB
      )
    }

    it('opens the Workstreams page in the current workspace', () => {
      usePluginPanelsStore.setState({ plugins: [workstreams] })
      useAppStore.setState({ activeView: 'tasks' })

      expect(goToNeedsYouSource(workstreamQuestion())).toBe(true)

      expect(useAppStore.getState().activeView).toBe('terminal')
      expect(useAppStore.getState().activeWorktreeId).toBe(worktree.id)
      expect(workstreamsTabs()).toHaveLength(1)
      expect(useAppStore.getState().activeTabTypeByWorktree[worktree.id]).toBe('plugin')
    })

    // the hold key Workstreams gives WRK2-11's question: its project and decision id
    const wrk211HoldKey = holdKeyOf({
      kind: 'plugin-approval',
      hostId: 'local',
      pluginKey: 'quirky.workstreams',
      projectKey: 'project:workday-digest-service',
      correlationId: 'dec_3f9a1c2b7e'
    })

    function sentTo(tabId: string) {
      const sent: unknown[] = []
      attachPanelNavigation({ tabId, generation: 'gen-1' }, (command) => sent.push(command))()
      return sent
    }

    it.each([
      ['a new tab', false],
      ['the tab already open', true]
    ])('sends the question’s project and decision to %s', (_case, alreadyOpen) => {
      usePluginPanelsStore.setState({ plugins: [workstreams] })
      const question = {
        ...workstreamQuestion(),
        item: { ...workstreamQuestion().item, holdKey: wrk211HoldKey }
      }
      if (alreadyOpen) {
        expect(goToNeedsYouSource(workstreamQuestion())).toBe(true)
      }

      expect(goToNeedsYouSource(question)).toBe(true)

      expect(workstreamsTabs()).toHaveLength(1)
      expect(sentTo(workstreamsTabs()[0].id)).toEqual([
        {
          slotId: 'quirky:approval',
          projectKey: 'project:workday-digest-service',
          resourceId: 'dec_3f9a1c2b7e'
        }
      ])
    })

    it('opens a reviewed change on the plugin record it saved', () => {
      const tabKey = 'plugin:quirky.pipelines/pipelines'
      usePluginPanelsStore.setState({
        plugins: [
          {
            ...workstreams,
            pluginKey: 'quirky.pipelines',
            panels: [{ id: 'pipelines', title: 'Pipelines', location: 'main', tabKey }]
          }
        ]
      })
      const change = entry({
        kind: 'approval',
        source: { kind: 'ask', id: 'ask_1' },
        holdKey: 'approval:local:ask_1',
        review: { pluginKey: 'quirky.pipelines', projectKey: 'project:shop', recordId: 'fix' }
      })

      expect(goToNeedsYouSource(change)).toBe(true)

      const tab = useAppStore
        .getState()
        .unifiedTabsByWorktree[worktree.id]?.find((candidate) => candidate.entityId === tabKey)
      expect(sentTo(tab?.id ?? '')).toEqual([
        { slotId: 'record', projectKey: 'project:shop', resourceId: 'fix' }
      ])
    })

    it('opens the page without a target when the hold key does not parse', () => {
      usePluginPanelsStore.setState({ plugins: [workstreams] })

      expect(goToNeedsYouSource(workstreamQuestion())).toBe(true)

      expect(sentTo(workstreamsTabs()[0].id)).toEqual([])
    })

    it('opens the page for an escalation, whose hold key names no plugin', () => {
      usePluginPanelsStore.setState({ plugins: [workstreams] })
      const escalation = workstreamQuestion()
      escalation.item.kind = 'workstream-escalation'
      escalation.item.holdKey = holdKeyOf({ kind: 'workstream-escalation', askId: 'ask-1' })

      expect(goToNeedsYouSource(escalation)).toBe(true)

      expect(workstreamsTabs()).toHaveLength(1)
      expect(sentTo(workstreamsTabs()[0].id)).toEqual([])
    })

    describe('from another plugin', () => {
      const TRACKER_TAB = 'plugin:acme.tracker/board'
      const tracker: PluginHostListEntry = {
        ...workstreams,
        pluginKey: 'acme.tracker',
        name: 'Tracker',
        panels: [
          {
            id: 'glance',
            title: 'Glance',
            location: 'sidebar',
            tabKey: 'plugin:acme.tracker/glance'
          },
          { id: 'board', title: 'Tracker', location: 'main', tabKey: TRACKER_TAB }
        ]
      }

      function trackerItem(kind: 'approval' | 'agent-finished', host = LOCAL): NeedsYouEntry {
        const holdKey = holdKeyOf({
          kind: 'plugin-approval',
          hostId: 'local',
          pluginKey: 'acme.tracker',
          projectKey: 'folder:notes',
          correlationId: 'offer:42'
        })
        const base = workstreamQuestion(host)
        return {
          ...base,
          item: { ...base.item, kind, holdKey, source: { kind: 'plugin-choice', id: holdKey } }
        }
      }

      function pluginTabs() {
        return (useAppStore.getState().unifiedTabsByWorktree[worktree.id] ?? []).filter(
          (tab) => tab.contentType === 'plugin'
        )
      }

      it.each(['approval', 'agent-finished'] as const)(
        'opens that plugin’s main panel on the %s it raised',
        (kind) => {
          usePluginPanelsStore.setState({ plugins: [workstreams, tracker] })

          expect(goToNeedsYouSource(trackerItem(kind))).toBe(true)

          expect(pluginTabs().map((tab) => tab.entityId)).toEqual([TRACKER_TAB])
          expect(sentTo(pluginTabs()[0].id)).toEqual([
            { slotId: 'quirky:approval', projectKey: 'folder:notes', resourceId: 'offer:42' }
          ])
        }
      )

      it.each([
        ['it has no main panel', { ...tracker, panels: tracker.panels.slice(0, 1) }, LOCAL],
        ['it is turned off', { ...tracker, status: 'disabled' as const }, LOCAL],
        ['it waits for its update to be reviewed', { ...tracker, needsReconsent: true }, LOCAL],
        ['a paired host raised it', tracker, REMOTE]
      ])('reports it cannot open when %s', (_case, plugin, host) => {
        usePluginPanelsStore.setState({ plugins: [workstreams, plugin] })

        expect(goToNeedsYouSource(trackerItem('approval', host))).toBe(false)
        expect(pluginTabs()).toHaveLength(0)
      })
    })

    it('focuses the Workstreams tab already open instead of adding another', () => {
      usePluginPanelsStore.setState({ plugins: [workstreams] })

      expect(goToNeedsYouSource(workstreamQuestion())).toBe(true)
      expect(goToNeedsYouSource(workstreamQuestion())).toBe(true)

      expect(workstreamsTabs()).toHaveLength(1)
    })

    it.each([
      ['the plugin is turned off', { ...workstreams, status: 'disabled' as const }],
      ['the plugin waits for its update to be reviewed', { ...workstreams, needsReconsent: true }],
      ['the plugin has no page', { ...workstreams, panels: [] }]
    ])('reports it cannot open when %s', (_case, plugin) => {
      usePluginPanelsStore.setState({ plugins: [plugin] })

      expect(goToNeedsYouSource(workstreamQuestion())).toBe(false)
      expect(workstreamsTabs()).toHaveLength(0)
    })

    it('shows the page and its target even without an open workspace', () => {
      usePluginPanelsStore.setState({ plugins: [workstreams] })
      useAppStore.setState({ activeWorktreeId: null, activeView: 'settings' })
      const question = workstreamQuestion()

      expect(
        goToNeedsYouSource({ ...question, item: { ...question.item, holdKey: wrk211HoldKey } })
      ).toBe(true)

      expect(useAppStore.getState()).toMatchObject({
        activeView: 'plugin-page',
        activePluginPage: workstreams.panels[0].tabKey
      })
      expect(workstreamsTabs()).toHaveLength(0)
      expect(sentTo(`page:${workstreams.panels[0].tabKey}`)).toHaveLength(1)
    })

    it('does not open the local Workstreams page for a paired host question', () => {
      usePluginPanelsStore.setState({ plugins: [workstreams] })

      expect(goToNeedsYouSource(workstreamQuestion(REMOTE))).toBe(false)
      expect(workstreamsTabs()).toHaveLength(0)
    })
  })
})

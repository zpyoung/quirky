// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { AskCardModel } from '@/store/slices/fork-ask-question-tool/asks'
import type {
  NeedsYouHostRef,
  NeedsYouHostState
} from '@/store/slices/needs-you/needs-you-host-state'
import type * as clientModule from './needs-you-client'
import type * as statusFeedModule from '@/runtime/structured-agent-session-status-feed'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session-wire'
import { INBOX_ITEM_KIND_VALUES, type InboxItem } from '../../../../shared/avatar/avatar-types'
import type { Tab } from '../../../../shared/tab-types'
import { needsYouOriginPath } from './needs-you-presentation'
import { CLAUDE_BASH_ROUND24_SCREENS } from '../../../../shared/__fixtures__/claude-bash-round24-screens'
import { CLAUDE_BASH_ROUND29_SCREENS } from '../../../../shared/__fixtures__/claude-bash-round29-screens'
import {
  needsYouItemView,
  worktreeKeysWaiting,
  type NeedsYouItem
} from '../../../../shared/needs-you/needs-you-types'

const mocks = vi.hoisted(() => ({
  answer: vi.fn(),
  cancel: vi.fn(),
  clear: vi.fn(),
  recent: vi.fn(),
  localStatus: new Map<string, AgentSessionStatusSummary>(),
  remoteStatus: new Map<string, AgentSessionStatusSummary>()
}))

vi.mock('./needs-you-client', async (importOriginal) => ({
  ...(await importOriginal<typeof clientModule>()),
  answerNeedsYouItem: mocks.answer,
  cancelNeedsYouItem: mocks.cancel,
  clearNeedsYouUpdates: mocks.clear,
  readNeedsYouRecent: mocks.recent
}))
vi.mock('@/runtime/structured-agent-session-status-feed', async (importOriginal) => ({
  ...(await importOriginal<typeof statusFeedModule>()),
  getStructuredAgentSessionStatusFeed: (target: RuntimeClientTarget) => ({
    activate: () => () => {},
    subscribe: () => () => {},
    getSnapshot: () => (target.kind === 'local' ? mocks.localStatus : mocks.remoteStatus)
  })
}))
vi.mock('./needs-you-navigation', () => ({ goToNeedsYouSource: vi.fn(() => true) }))
vi.mock('@/fork-hosted-review-sitter/fix-checks-agent-launch', () => ({
  startFixChecksAgent: vi.fn()
}))

import NeedsYouPanel from './NeedsYouPanel'
import { goToNeedsYouSource } from './needs-you-navigation'
import { NeedsYouAlreadyResolvedError } from './needs-you-client'

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0)
const MINUTE = 60_000
const initialState = useAppStore.getState()

const LOCAL: NeedsYouHostRef = { hostKey: 'local', environmentId: null, label: 'This computer' }
const BUILD_BOX: NeedsYouHostRef = {
  hostKey: 'runtime:build-box',
  environmentId: 'build-box',
  label: 'build-box'
}
const OVH: NeedsYouHostRef = { hostKey: 'runtime:ovh-1', environmentId: 'ovh-1', label: 'ovh-1' }

function inboxItem(overrides: Partial<InboxItem>): InboxItem {
  return {
    id: 'itm_1',
    kind: 'ask',
    source: { kind: 'ask', id: 'ask-1' },
    originalText: 'A question',
    floor: null,
    blocked: true,
    informational: false,
    holdKey: 'ask:local:ask-1',
    directNotice: null,
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  }
}

function decision(): NeedsYouItem {
  return needsYouItemView(
    inboxItem({
      id: 'itm_decision',
      kind: 'workstream-decision',
      source: { kind: 'workstream', id: 'dec-1', workstreamId: 'ws-billing' },
      holdKey: 'wsdec:ws-billing:dec-1',
      title: 'Add decimal.js to the web package, or store integer cents?',
      originalText: 'Add decimal.js to the web package, or store integer cents?',
      answerOptions: [
        { id: 'add', label: 'Add decimal.js', recommended: true },
        { id: 'cents', label: 'Integer cents' }
      ],
      origin: {
        projectLabel: 'quirky',
        workspaceLabel: null,
        workspaceKind: 'git',
        worktreeId: null,
        paneKey: null,
        workstreamId: 'ws-billing',
        workstreamLabel: 'billing',
        loopLabel: null,
        agentLabel: 'liaison'
      },
      createdAt: NOW - 14 * MINUTE
    })
  )
}

function permission(): NeedsYouItem {
  return needsYouItemView(
    inboxItem({
      id: 'itm_permission',
      kind: 'permission',
      source: { kind: 'terminal', id: 'pane-1', worktreeId: 'wt-invoice' },
      holdKey: 'perm:tab-1:1:100',
      title: 'Run a shell command',
      command: 'rm -rf dist && pnpm build',
      origin: {
        projectLabel: 'quirky',
        workspaceLabel: 'invoice-rounding',
        workspaceKind: 'git',
        worktreeId: 'wt-invoice',
        paneKey: null,
        workstreamId: null,
        workstreamLabel: null,
        loopLabel: null,
        agentLabel: 'Claude'
      },
      createdAt: NOW - 6 * MINUTE
    })
  )
}

function forcePush(): NeedsYouItem {
  return needsYouItemView(
    inboxItem({
      id: 'itm_floor',
      kind: 'heimdall-approval',
      source: { kind: 'watcher', id: 'watcher-1' },
      holdKey: 'heimdall:watcher-1:entry-1',
      floor: 'irreversible',
      title: 'Force-push squashed review fixes to PR #418',
      originalText: 'The reviewer asked for the 3 fix commits to be squashed.',
      answerOptions: [{ id: 'approve', label: 'Force-push to PR #418' }],
      origin: {
        projectLabel: 'customcheckout',
        workspaceLabel: 'PR #418',
        workspaceKind: 'git',
        worktreeId: null,
        paneKey: null,
        workstreamId: null,
        workstreamLabel: null,
        loopLabel: null,
        agentLabel: 'Heimdall watcher'
      },
      createdAt: NOW - MINUTE
    })
  )
}

function update(id: string, title: string, minutesAgo: number): NeedsYouItem {
  return needsYouItemView(
    inboxItem({
      id,
      kind: 'agent-finished',
      source: { kind: 'terminal', id },
      holdKey: `done:${id}:1`,
      blocked: false,
      informational: true,
      title,
      createdAt: NOW - minutesAgo * MINUTE
    })
  )
}

function ledger(host: NeedsYouHostRef, items: readonly NeedsYouItem[]): NeedsYouHostState {
  const waitingWorktreeIds = worktreeKeysWaiting(items)
  return { ...host, mode: 'ledger', items, waitingWorktreeIds, endedRevision: 0 }
}

function seed(...hosts: NeedsYouHostState[]): void {
  useAppStore.setState({
    needsYouHosts: Object.fromEntries(hosts.map((host) => [host.hostKey, host]))
  })
}

function renderPanel(): void {
  render(
    <TooltipProvider>
      <NeedsYouPanel />
    </TooltipProvider>
  )
}

function rowTitles(): string[] {
  return [...document.querySelectorAll('[data-needs-you-row]')].map(
    (row) => row.querySelector('button[aria-expanded]:not([aria-haspopup])')?.textContent ?? ''
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  mocks.answer.mockReset()
  mocks.cancel.mockReset()
  mocks.clear.mockReset()
  mocks.recent.mockReset()
  mocks.recent.mockResolvedValue([])
  vi.mocked(goToNeedsYouSource).mockClear()
  mocks.localStatus.clear()
  mocks.remoteStatus.clear()
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
  vi.useRealTimers()
})

describe('NeedsYouPanel', () => {
  it.each([...CLAUDE_BASH_ROUND24_SCREENS, ...CLAUDE_BASH_ROUND29_SCREENS])(
    'shows only the permission warning, not chat prose, on collapsed $name',
    ({ command, warning, clipped }) => {
      const chat = 'I need to rebuild before the tests.'
      seed(
        ledger(LOCAL, [
          needsYouItemView(
            inboxItem({
              ...permission(),
              source: { kind: 'terminal-approval', id: 'pane-1', worktreeId: 'wt-invoice' },
              title: `Run ${command.split('\n')[0]}`,
              command,
              context: chat,
              permissionWarning: warning ?? '',
              commandClipped: clipped,
              answerOptions: []
            })
          )
        ])
      )
      renderPanel()
      const clippedNote =
        "Claude's screen can't show the whole command, so answer it in the terminal."
      const row = document.querySelector('[data-needs-you-row]')
      expect(row).not.toHaveTextContent(chat)
      expect(row?.querySelectorAll('p')).toHaveLength((warning ? 1 : 0) + (clipped ? 1 : 0))
      expect(screen.getByRole('button', { name: /^Go to terminal$/ })).toBeVisible()
      expect(screen.queryByRole('button', { name: /^Yes$/ })).not.toBeInTheDocument()
      if (warning) {
        expect(screen.getByText(warning, { exact: true })).toBeVisible()
      }
      if (clipped) {
        expect(screen.getByText(clippedNote, { exact: true })).toBeVisible()
        fireEvent.click(screen.getByRole('button', { name: /^Run / }))
        expect(screen.getByText(clippedNote, { exact: true })).toBeVisible()
      } else {
        expect(screen.queryByText(clippedNote)).not.toBeInTheDocument()
      }
    }
  )

  it('shows Claude’s countdown beside Yes and No on a collapsed approval (round 20)', () => {
    const countdown =
      '⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended session'
    seed(
      ledger(LOCAL, [
        needsYouItemView(
          inboxItem({
            ...permission(),
            source: { kind: 'terminal-approval', id: 'pane-1', worktreeId: 'wt-invoice' },
            title: 'Run rm $S/*.png',
            command: 'rm $S/*.png',
            context: countdown,
            permissionWarning: countdown,
            answerOptions: [
              { id: 'allow', label: 'Yes' },
              { id: 'deny', label: 'No' }
            ]
          })
        )
      ])
    )
    renderPanel()
    expect(screen.getByText(countdown, { exact: true })).toBeVisible()
    expect(screen.getByRole('button', { name: /^Yes$/ })).toBeVisible()
  })

  it('names the avatar on the cleanup approval that has no workspace (round 22)', () => {
    const title = 'The avatar wants to: Remove these 23 merged worktrees from Quirky and git'
    seed(
      ledger(LOCAL, [
        needsYouItemView(
          inboxItem({
            kind: 'approval',
            source: { kind: 'ask', id: 'ask_287c7c80-2438-45c7-b6b7-20c621548a41' },
            title,
            originalText: title,
            origin: {
              workspaceLabel: null,
              workstreamLabel: null,
              projectLabel: null,
              workspaceKind: null,
              worktreeId: null,
              paneKey: null,
              workstreamId: null,
              loopLabel: null,
              agentLabel: 'The avatar'
            }
          })
        )
      ])
    )
    renderPanel()
    const origin = document.querySelector('[data-needs-you-origin]')
    expect(origin).toHaveTextContent('The avatar')
    expect(origin).toHaveAttribute('title', 'The avatar')
    expect(origin).not.toHaveTextContent('ask_')
    expect(screen.getByRole('button', { name: title })).toBeVisible()
  })

  it('keeps the question text separate from its missing origin names (rounds 6, 14 and 15)', () => {
    const cases: {
      kind: InboxItem['kind']
      text: string
      agent: string | null
      expected: string
    }[] = [
      { kind: 'permission', text: 'Claude needs your input', agent: 'Claude', expected: 'Claude' },
      { kind: 'ask', text: 'How long should a mute last?', agent: null, expected: 'Question' },
      {
        kind: 'ask',
        text: "WRK2-16 is ready (service #25, web #27; checks pass on this Mac), but main requires the 'checks' status, even for admins, and Actions is off, so GitHub won't merge. How should they get in?",
        agent: null,
        expected: 'Question'
      }
    ]
    for (const { kind, text, agent, expected } of cases) {
      const item = needsYouItemView(
        inboxItem({
          kind,
          originalText: text,
          origin: {
            workspaceLabel: ' ',
            workstreamLabel: null,
            projectLabel: null,
            workspaceKind: null,
            worktreeId: null,
            paneKey: null,
            workstreamId: null,
            loopLabel: null,
            agentLabel: agent
          }
        })
      )
      expect(needsYouOriginPath({ key: item.id, host: LOCAL, item, legacyAsk: null }).full).toBe(
        expected
      )
      expect(item.originalText).toBe(text)
    }
  })

  it.each(INBOX_ITEM_KIND_VALUES)(
    'uses plain words for an unnamed %s from an older host',
    (kind) => {
      const item = needsYouItemView(
        inboxItem({
          kind,
          source: {
            kind,
            id: 'ask_287c7c80-2438-45c7-b6b7-20c621548a41',
            workstreamId: 'ws_287c7c80',
            worktreeId: '47a68e95-9d8e-4032-b297-4413f9dafb7e'
          }
        })
      )
      const path = needsYouOriginPath({ key: item.id, host: BUILD_BOX, item, legacyAsk: null })
      expect(path.place).toMatch(/[A-Za-z]/)
      expect(path.full).toContain('build-box')
      expect(path.full).not.toMatch(/ask_|ws_|47a68e95/)
    }
  )

  it('lists what waits on you oldest first, with answers only where Quirky can deliver them', () => {
    seed(
      ledger(LOCAL, [
        forcePush(),
        decision(),
        permission(),
        update('u1', 'PR #812 · 2 of 14 checks failing', 22),
        update('u2', 'Claude finished in docs-sweep', 3)
      ])
    )
    renderPanel()

    expect(rowTitles()).toEqual([
      'Add decimal.js to the web package, or store integer cents?',
      'Run a shell command',
      'Force-push squashed review fixes to PR #418'
    ])
    expect(screen.getByText('14m')).toBeInTheDocument()
    expect(screen.getByText('6m')).toBeInTheDocument()
    expect(screen.getByText('1m')).toBeInTheDocument()
    expect(document.querySelector('[data-needs-you-tab-count]')).toHaveTextContent('3')

    const [decisionRow, permissionRow, floorRow] = [
      ...document.querySelectorAll<HTMLElement>('[data-needs-you-row]')
    ]
    expect(within(decisionRow).getByRole('button', { name: 'Add decimal.js' })).toBeInTheDocument()
    expect(within(decisionRow).getByRole('button', { name: 'Integer cents' })).toBeInTheDocument()

    // a terminal agent's prompt has no answer channel here: the command and a way to its terminal
    expect(within(permissionRow).getByText('rm -rf dist && pnpm build')).toBeInTheDocument()
    expect(
      within(permissionRow).getByRole('button', { name: /Go to terminal/ })
    ).toBeInTheDocument()
    expect(within(permissionRow).queryByRole('button', { name: /allow|deny/i })).toBeNull()

    expect(screen.getByRole('button', { name: 'Clear all' })).toBeInTheDocument()
    expect(screen.getByText('Claude finished in docs-sweep')).toBeInTheDocument()

    expect(within(floorRow).getByText('Irreversible')).toBeInTheDocument()
    expect(within(floorRow).queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(within(floorRow).queryByRole('button', { name: 'Force-push to PR #418' })).toBeNull()
  })

  it('lets a remote terminal question be answered by its choices without opening the terminal', async () => {
    const item = needsYouItemView(
      inboxItem({
        id: 'itm_boss',
        kind: 'permission',
        source: { kind: 'terminal-question', id: 'boss-pane' },
        holdKey: 'perm:boss-pane:100-boss-call',
        title: 'Which boss should follow it in wave 7?',
        answerOptions: [
          { id: 'boss/0', label: 'Molten Knight' },
          { id: 'boss/1', label: 'Brood Queen' },
          { id: 'boss/2', label: 'Pulse Golem' }
        ]
      })
    )
    mocks.answer.mockResolvedValue(undefined)
    const host = ledger(BUILD_BOX, [item])
    seed(host)
    renderPanel()

    expect(screen.getByRole('button', { name: /^Molten Knight$/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /^Pulse Golem$/ })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: /^Brood Queen$/ }))

    await waitFor(() =>
      expect(mocks.answer).toHaveBeenCalledWith(host, item.id, { optionId: 'boss/1' })
    )
  })

  it('replies to a Codex question that ended its turn without opening the terminal (rounds 12 and 14)', async () => {
    const item = needsYouItemView(
      inboxItem({
        id: 'itm_go_ahead',
        kind: 'permission',
        source: { kind: 'terminal-reply', id: 'codex-pane', worktreeId: 'wt-rename' },
        holdKey: 'perm:codex-pane:100',
        title: '**Do I have your go-ahead to build WRK-23?**',
        context:
          '1. Add a Rename action directly in the saved formations list, with Save and Cancel controls.\n2. Update only the name and test that it persists after reload with every other detail unchanged.\n\n**Do I have your go-ahead to build WRK-23?**'
      })
    )
    mocks.answer.mockResolvedValue(item)
    const host = ledger(LOCAL, [item])
    seed(host)
    renderPanel()
    const user = userEvent.setup()

    expect(screen.getByRole('button', { name: /Go to terminal/ })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Reply…' }))
    await user.type(
      screen.getByRole('textbox', { name: 'Add a note' }),
      'Yes, go ahead and build WRK-23.'
    )
    await user.click(screen.getByRole('button', { name: 'Send answer' }))

    expect(mocks.answer).toHaveBeenCalledExactlyOnceWith(host, item.id, {
      text: 'Yes, go ahead and build WRK-23.'
    })
    expect(await screen.findByText('Sent “Yes, go ahead and build WRK-23.”.')).toBeInTheDocument()
  })

  it.each([
    { label: 'Yes', id: 'allow' },
    { label: 'No', id: 'deny' }
  ])(
    'answers a remote terminal permission with $label without opening its terminal',
    async ({ label, id }) => {
      const item = needsYouItemView({
        ...permission(),
        source: { kind: 'terminal-approval', id: 'pane-1' },
        answerOptions: [
          { id: 'allow', label: 'Yes' },
          { id: 'deny', label: 'No' }
        ]
      })
      const host = ledger(BUILD_BOX, [item])
      seed(host)
      renderPanel()
      mocks.answer.mockResolvedValue(item)
      fireEvent.click(screen.getByRole('button', { name: label }))
      await waitFor(() =>
        expect(mocks.answer).toHaveBeenCalledWith(host, item.id, { optionId: id })
      )
      expect(await screen.findByText(`Sent “${label}”.`)).toBeInTheDocument()
    }
  )

  it.each([
    {
      kind: 'permission' as const,
      source: 'terminal-approval',
      command: `printf '%s' '${'a'.repeat(240)}'`
    },
    {
      kind: 'permission' as const,
      source: 'terminal-approval',
      command: '# tidy build output\nrm -rf ~/work/x'
    },
    {
      kind: 'chat-prompt' as const,
      source: 'chat-approval',
      command: '# tidy build output\nrm -rf ~/work/x'
    }
  ])(
    'shows the complete $source command before offering Yes and No: $command',
    ({ kind, source, command }) => {
      const item = needsYouItemView({
        ...permission(),
        kind,
        command,
        title: `Run ${command}`.slice(0, 200),
        source: { kind: source, id: 'pane-1' },
        answerOptions: [
          { id: 'allow', label: 'Yes' },
          { id: 'deny', label: 'No' }
        ]
      })
      seed(ledger(LOCAL, [item]))
      renderPanel()
      expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Review before deciding' }))
      expect(document.querySelector('pre[data-needs-you-command]')?.textContent).toBe(command)
      expect(screen.getByRole('button', { name: 'Yes' })).toBeVisible()
      expect(screen.getByRole('button', { name: 'No' })).toBeVisible()
    }
  )

  it('shows the whole change before offering Approve for one that is always reviewed first', () => {
    const change = 'YAML changes:\n-name: Feature\n+name: Ship it'
    seed(
      ledger(LOCAL, [
        needsYouItemView(
          inboxItem({
            kind: 'approval',
            source: { kind: 'ask', id: 'ask_1' },
            context: change,
            review: { pluginKey: 'quirky.pipelines', projectKey: 'project:shop', recordId: 'fix' }
          })
        )
      ])
    )
    renderPanel()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Review before deciding' }))
    expect(document.querySelector('[data-needs-you-row]')?.textContent).toContain(change)
    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible()
  })

  it('counts a question while the avatar holds it and offers its answer with the other waits', () => {
    const held = needsYouItemView(
      inboxItem({
        id: 'itm_cap',
        kind: 'loop-cap',
        source: { kind: 'loop', id: 'docs-sweep' },
        holdKey: 'loop:docs-sweep:cap',
        state: 'held',
        title: 'Loop reached its 20-iteration cap',
        answerOptions: [{ id: 'extend', label: 'Raise cap to 30' }],
        createdAt: NOW - 40_000
      })
    )
    seed(ledger(LOCAL, [decision(), held]))
    renderPanel()

    const section = screen.getByRole('region', { name: 'Waiting on you' })
    expect(screen.queryByText('not counted yet')).toBeNull()
    expect(within(section).getByText('Loop reached its 20-iteration cap')).toBeInTheDocument()
    expect(within(section).getByRole('button', { name: 'Raise cap to 30' })).toBeInTheDocument()
    expect(document.querySelector('[data-needs-you-tab-count]')).toHaveTextContent('2')
  })

  it('says nothing needs you, and opens Recent from there', async () => {
    seed(ledger(LOCAL, []))
    renderPanel()

    expect(screen.getByText('Nothing needs you')).toBeInTheDocument()
    expect(document.querySelector('[data-needs-you-tab-count]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open Recent' }))
    expect(await screen.findByText('Nothing in the last 7 days')).toBeInTheDocument()
  })

  it('identifies repeated reports and same-number PRs in Recent without changing their history', async () => {
    const report = needsYouItemView(
      inboxItem({
        id: 'report',
        kind: 'finished',
        source: { kind: 'agent-session', id: 'review-session', worktreeId: 'wrk-27-mute-key' },
        title: 'An agent has a report ready',
        originalText: 'An agent has a report ready',
        state: 'resolved',
        origin: {
          projectLabel: 'workday-runewright',
          workspaceLabel: 'wrk-27-mute-key',
          workspaceKind: 'git',
          worktreeId: 'wrk-27-mute-key',
          paneKey: null,
          workstreamId: null,
          workstreamLabel: null,
          loopLabel: null,
          agentLabel: 'Chat'
        }
      })
    )
    const reportTab: Tab = {
      id: 'agent-session:review-session',
      entityId: 'review-session',
      worktreeId: 'wrk-27-mute-key',
      groupId: 'chat-group',
      executionHostId: BUILD_BOX.hostKey,
      contentType: 'agent-session',
      label: 'Chat',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: NOW
    }
    useAppStore.setState({
      unifiedTabsByWorktree: {
        'wrk-27-mute-key': [
          { ...reportTab, executionHostId: LOCAL.hostKey, customLabel: 'Wrong host' },
          reportTab,
          {
            ...reportTab,
            id: 'agent-session:cleanup',
            entityId: 'cleanup',
            label: 'Claude Chat',
            customLabel: null
          }
        ]
      }
    })
    for (const [sessionId, conversationName] of [
      ['review-session', 'Check WRK-26 defeat message'],
      ['cleanup', 'Runewright merged-PR worktree cleanup']
    ] as const) {
      mocks.remoteStatus.set(sessionId, {
        sessionId,
        workspaceId: 'wrk-27-mute-key',
        agent: 'claude',
        status: 'idle',
        latestPrompt: '',
        updatedAt: NOW,
        conversationName
      })
    }
    mocks.localStatus.set('review-session', {
      ...mocks.remoteStatus.get('review-session')!,
      conversationName: 'Wrong host'
    })
    const secondReport = needsYouItemView(
      inboxItem({
        ...report,
        id: 'cleanup-report',
        source: { ...report.source, id: 'cleanup' },
        updatedAt: NOW - 6 * MINUTE
      })
    )
    const ready = needsYouItemView(
      inboxItem({
        ...report,
        id: 'ready',
        kind: 'pr-ready',
        source: {
          kind: 'pull-request',
          id: '41',
          repoId: 'runewright',
          worktreeId: 'wrk-27-mute-key'
        },
        title: 'Checks passed on #41',
        originalText: 'Checks passed on #41: WRK-27 Toggle game sound with M',
        context:
          'WRK-27 Toggle game sound with M\nhttps://github.com/zpyoung/workday-runewright/pull/41',
        resolution: { by: 'source', reason: 'withdrawn', at: NOW - MINUTE }
      })
    )
    const other = needsYouItemView(
      inboxItem({
        ...ready,
        id: 'pando-ready',
        source: { kind: 'pull-request', id: '41', repoId: 'pando' },
        origin: {
          ...report.origin!,
          projectLabel: 'workday-pando',
          workspaceLabel: 'chore-notification-badge',
          workspaceKind: 'folder-workspace'
        },
        context: undefined
      })
    )
    const answered = needsYouItemView(
      inboxItem({
        ...report,
        id: 'tower-choice',
        kind: 'ask',
        source: { kind: 'ask', id: 'tower-question', worktreeId: 'wrk-27-mute-key' },
        title:
          "Which new tower should I build? Today's Spire and Ground seal both live on their own generator and start each wave empty. Each idea here is a new tower body that changes that.",
        resolution: {
          by: 'you',
          surface: 'desktop',
          reason: 'answered',
          answerLabel: 'Crucible: fed by kills',
          at: NOW - 5 * MINUTE
        }
      })
    )
    mocks.recent.mockResolvedValue([report, ready, other, answered, secondReport])
    seed(ledger(BUILD_BOX, []))
    renderPanel()
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Recent' }))
    expect(await screen.findAllByText('An agent has a report ready')).toHaveLength(2)
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(5)
    expect(rows[0]).toHaveTextContent(
      'build-box · workday-runewright · wrk-27-mute-key · Check WRK-26 defeat message'
    )
    expect(rows[0]).toHaveTextContent('Resolved')
    expect(within(rows[0]).getByText(/build-box · workday-runewright/)).not.toHaveTextContent(
      'Chat'
    )
    expect(rows[1]).toHaveTextContent('WRK-27 Toggle game sound with M')
    expect(rows[1]).toHaveTextContent('No longer needs attention')
    expect(rows[1]).not.toHaveTextContent('Merged')
    expect(rows[2]).toHaveTextContent('workday-pando · chore-notification-badge')
    expect(rows[3]).toHaveTextContent('Crucible: fed by kills')
    expect(rows[3]).toHaveTextContent('You · desktop')
    expect(rows[4]).toHaveTextContent('Runewright merged-PR worktree cleanup')
    expect(within(rows[4]).getByText(/build-box · workday-runewright/)).not.toHaveTextContent(
      'Claude Chat'
    )
    act(() => useAppStore.setState({ unifiedTabsByWorktree: {} }))
    expect(rows[0]).toHaveTextContent('Check WRK-26 defeat message')
    expect(rows[4]).toHaveTextContent('Runewright merged-PR worktree cleanup')
    expect(screen.queryByText(/Wrong host/)).toBeNull()
    expect(screen.queryByText('Withdrawn')).toBeNull()

    await userEvent.setup().click(within(rows[1]).getByRole('button'))
    expect(goToNeedsYouSource).toHaveBeenLastCalledWith(
      expect.objectContaining({
        host: expect.objectContaining(BUILD_BOX),
        item: ready
      })
    )
    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.answer).not.toHaveBeenCalled()
  })

  it('keeps older history readable and explains when its source cannot be opened', async () => {
    mocks.recent.mockResolvedValue([
      needsYouItemView(
        inboxItem({
          id: 'gone',
          kind: 'ci-failing',
          source: { kind: 'pull-request', id: '26' },
          title: 'Checks failing on #26',
          state: 'resolved',
          resolution: { by: 'source', reason: 'source-gone', at: NOW }
        })
      )
    ])
    seed(ledger(LOCAL, []))
    renderPanel()
    const user = userEvent.setup()
    await user.click(screen.getByRole('tab', { name: 'Recent' }))
    const open = await screen.findByRole('button', { name: 'Checks failing on #26' })
    expect(screen.getByText('its source is gone')).toBeInTheDocument()
    vi.mocked(goToNeedsYouSource).mockReturnValueOnce(false)
    await user.click(open)
    expect(screen.getByRole('status')).toHaveTextContent('The source is no longer available here.')
  })

  it('hides a host without contact and shows only an older host’s pending asks', () => {
    const ask: AskCardModel = {
      askId: 'ask-1',
      paneKey: null,
      status: 'pending',
      partial: {},
      spec: {
        questions: [
          {
            id: 'q1',
            type: 'select',
            question: 'Deploy to staging now, or wait for the migration to finish?',
            options: [
              { value: 'now', label: 'Deploy now' },
              { value: 'wait', label: 'Wait for migration' }
            ]
          }
        ]
      }
    }
    const olderItem: NeedsYouItem = {
      ...needsYouItemView(
        inboxItem({
          id: 'legacy-ask:ask-1',
          hostId: OVH.hostKey,
          source: { kind: 'ask', id: 'ask-1' },
          holdKey: 'ask:ask-1',
          title: 'Deploy to staging now, or wait for the migration to finish?',
          createdAt: NOW - 3 * MINUTE
        })
      ),
      answerShape: 'none'
    }
    seed(
      ledger(LOCAL, []),
      { ...BUILD_BOX, mode: 'no-contact', lastContactAt: NOW - 12 * MINUTE },
      {
        ...OVH,
        mode: 'older-version',
        version: '2026.11',
        items: [olderItem],
        asksById: new Map([['ask-1', ask]])
      }
    )
    renderPanel()

    expect(screen.getByText('No contact with build-box. Last contact 12m ago.')).toBeInTheDocument()
    expect(
      screen.getByText('ovh-1 runs Quirky 2026.11. Only its pending asks show here.')
    ).toBeInTheDocument()
    const [row] = document.querySelectorAll<HTMLElement>('[data-needs-you-row]')
    expect(within(row).getByText('ovh-1')).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Deploy now' })).toBeInTheDocument()
    expect(document.querySelector('[data-needs-you-tab-count]')).toHaveTextContent('1')
  })

  it('confirms an answer in the row, and says who answered when yours came too late', async () => {
    seed(ledger(LOCAL, [decision()]))
    renderPanel()
    mocks.answer.mockResolvedValueOnce(decision())

    fireEvent.click(screen.getByRole('button', { name: 'Add decimal.js' }))

    expect(mocks.answer).toHaveBeenCalledWith(expect.objectContaining(LOCAL), 'itm_decision', {
      optionId: 'add'
    })
    expect(await screen.findByText('Sent “Add decimal.js”.')).toBeInTheDocument()

    cleanup()
    seed(ledger(LOCAL, [decision()]))
    renderPanel()
    const winner: NeedsYouItem = {
      ...decision(),
      state: 'resolved',
      resolution: { by: 'you', surface: 'phone', answerLabel: 'Integer cents', at: NOW }
    }
    mocks.answer.mockRejectedValueOnce(new NeedsYouAlreadyResolvedError(winner))

    fireEvent.click(screen.getByRole('button', { name: 'Add decimal.js' }))

    expect(await screen.findByText('Answered on your phone: Integer cents')).toBeInTheDocument()
  })

  it.each([
    { host: LOCAL, recommended: false },
    { host: BUILD_BOX, recommended: true }
  ])(
    'requires an explicit choice on $host.label (recommended: $recommended)',
    async ({ host, recommended }) => {
      const question = needsYouItemView(
        inboxItem({
          kind: 'chat-prompt',
          source: { kind: 'chat-question', id: 'chat-1' },
          title: 'Which piece should I build?',
          answerOptions: [
            { id: 'facebook', label: 'Facebook Marketplace' },
            { id: 'watch', label: 'Catch broken watch sources', recommended },
            { id: 'docker', label: 'Docker and demo mode' }
          ]
        })
      )
      seed(ledger(host, [question]))
      renderPanel()
      const user = userEvent.setup()
      await user.click(screen.getByRole('button', { name: question.title }))

      const send = screen.getByRole('button', { name: 'Send answer' })
      expect(send).toBeDisabled()
      expect(screen.getAllByRole('radio', { checked: false })).toHaveLength(3)
      await user.click(send)
      expect(mocks.answer).not.toHaveBeenCalled()

      await user.click(screen.getByRole('radio', { name: /Catch broken watch sources/ }))
      expect(send).toBeEnabled()
      expect(screen.getByRole('radio', { name: 'Facebook Marketplace' })).not.toBeChecked()

      await user.click(screen.getByRole('button', { name: 'Collapse' }))
      await user.click(screen.getByRole('button', { name: question.title }))
      expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled()
      expect(screen.getAllByRole('radio', { checked: false })).toHaveLength(3)

      await user.click(screen.getByRole('radio', { name: /Catch broken watch sources/ }))
      mocks.answer.mockResolvedValueOnce(question)
      await user.click(screen.getByRole('button', { name: 'Send answer' }))

      expect(mocks.answer).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining(host),
        question.id,
        {
          optionId: 'watch'
        }
      )
      expect(await screen.findByText('Sent “Catch broken watch sources”.')).toBeInTheDocument()
    }
  )

  it('sends a note without attaching an unchosen option', async () => {
    seed(ledger(LOCAL, [decision()]))
    renderPanel()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: decision().title }))
    const send = screen.getByRole('button', { name: 'Send answer' })
    const note = screen.getByRole('textbox', { name: 'Add a note' })

    await user.type(note, '   ')
    expect(send).toBeDisabled()
    await user.type(note, 'Keep the existing dependency')
    expect(send).toBeEnabled()
    expect(screen.getAllByRole('radio', { checked: false })).toHaveLength(2)
    mocks.answer.mockResolvedValueOnce(decision())
    await user.click(send)

    expect(mocks.answer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining(LOCAL),
      'itm_decision',
      {
        text: 'Keep the existing dependency'
      }
    )
    expect(await screen.findByText('Sent “Keep the existing dependency”.')).toBeInTheDocument()
  })

  it('says so when Go to workstream cannot open the question it came from', async () => {
    const question =
      'What should the week page compare with last week? A) change counts, total and per repo (recommended). B) total and per repo, plus by category. C) one total line per week. (I could not read WRK2-11: the tracker returned scope_denied.'
    const holdKey = 'plugin-approval:local:quirky.workstreams:project:digest:corr-1'
    const item = needsYouItemView(
      inboxItem({
        id: 'itm_week_page',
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
        },
        createdAt: NOW - 21 * MINUTE
      })
    )
    seed(ledger(LOCAL, [item]))
    renderPanel()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: item.title }))
    vi.mocked(goToNeedsYouSource).mockReturnValueOnce(false)
    const toastError = vi.spyOn(toast, 'error').mockReturnValue('toast-1')

    await user.click(screen.getByRole('button', { name: /Go to workstream/ }))

    expect(goToNeedsYouSource).toHaveBeenCalledWith(expect.objectContaining({ item }))
    // a toast, because the row's own error line sits below the answers, off screen for a long question
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't open where this came from in this window."
    )
    toastError.mockRestore()
  })

  it('opens an irreversible item as a detail that names the action and needs a reason to reject', async () => {
    seed(ledger(LOCAL, [forcePush()]))
    renderPanel()
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'Review before deciding' }))

    expect(screen.getByRole('button', { name: 'Force-push to PR #418' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reject…' }))
    const send = screen.getByRole('button', { name: 'Send rejection' })
    expect(send).toBeDisabled()

    mocks.answer.mockResolvedValueOnce(forcePush())
    await user.type(screen.getByRole('textbox'), 'keep the fix commits separate')
    await user.click(send)

    await waitFor(() =>
      expect(mocks.answer).toHaveBeenCalledWith(expect.objectContaining(LOCAL), 'itm_floor', {
        optionId: 'reject',
        text: 'keep the fix commits separate'
      })
    )
    await act(async () => undefined)
  })

  it('does not present the PR title and URL as failing checks when the checks are unknown', async () => {
    const ciFailing = needsYouItemView(
      inboxItem({
        id: 'itm_ci',
        kind: 'ci-failing',
        source: { kind: 'pull-request', id: '812', repoId: 'repo-1', worktreeId: 'wt-picker' },
        holdKey: 'ci:812',
        blocked: false,
        informational: true,
        title: 'Checks failing on #812',
        context: 'Fix picker crash\nhttps://github.com/acme/app/pull/812',
        createdAt: NOW - 5 * MINUTE
      })
    )
    seed(ledger(LOCAL, [ciFailing]))
    renderPanel()
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'Checks failing on #812' }))

    expect(screen.getByText('Open the PR to see which checks failed')).toBeInTheDocument()
    expect(document.querySelector('[data-needs-you-checks]')).toBeNull()
    expect(screen.queryByText('Fix picker crash')).toBeNull()
    expect(screen.queryByText('https://github.com/acme/app/pull/812')).toBeNull()
  })
})

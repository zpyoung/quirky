// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as ActivateTabAndFocusPaneModule from '@/lib/activate-tab-and-focus-pane'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import {
  activationMocks,
  agentStore,
  agentView,
  mockAgent,
  resetAgentFixture
} from './worktree-card-agents-fixture'
import WorktreeCardAgents from './WorktreeCardAgents'

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'

const ownerActivationMocks = vi.hoisted(() => ({ activateTerminalTabOnOwner: vi.fn() }))
const staleAgentRowMocks = vi.hoisted(() => ({ dismissStaleAgentRowByKey: vi.fn() }))
const structuredActivationMocks = vi.hoisted(() => ({
  activateStructuredAgentSessionTab: vi.fn()
}))

vi.mock('@/lib/terminal-tab-owner-activation', () => ({
  activateTerminalTabOnOwner: ownerActivationMocks.activateTerminalTabOnOwner
}))

vi.mock('../terminal-pane/stale-agent-row', () => ({
  dismissStaleAgentRowByKey: staleAgentRowMocks.dismissStaleAgentRowByKey
}))

vi.mock('@/lib/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTab: structuredActivationMocks.activateStructuredAgentSessionTab
}))

let structuredTabIds = new Set<string>()

type Worker = {
  tabId: string
  agentType: string
  prompt: string
  paneKey?: string
  attributedTo?: string | null
}

function showWorker({
  tabId,
  agentType,
  prompt,
  paneKey = makePaneKey(tabId, LEAF_A),
  attributedTo = 'wt-1'
}: Worker): string {
  agentView.agents = [workerRow(paneKey, tabId, agentType, prompt)]
  agentStore.agentStatusByPaneKey = attributedTo ? { [paneKey]: { worktreeId: attributedTo } } : {}
  return paneKey
}

function workerRow(
  paneKey: string,
  tabId: string,
  agentType: string,
  prompt: string
): DashboardAgentRow {
  return mockAgent({
    paneKey,
    tabId,
    agentType,
    prompt,
    worktreeId: 'wt-1',
    rowSource: 'live',
    startedAt: 1000
  })
}

function hydrateTabs(...tabIds: string[]): void {
  agentStore.tabsByWorktree = { 'wt-1': tabIds.map((id) => ({ id })) }
}

function activateRow(tabId: string, paneKey: string): void {
  renderToStaticMarkup(<WorktreeCardAgents worktreeId="wt-1" />)
  expect(agentView.rowActivations).toHaveLength(1)
  agentView.rowActivations[0].onActivate(tabId, paneKey)
}

function expectPaneFocused(tabId: string, paneKey: string): void {
  expect(activationMocks.activateTabAndFocusPane).toHaveBeenCalledWith(tabId, LEAF_A, {
    ackPaneKeyOnSuccess: paneKey,
    flashFocusedPane: true,
    scrollToBottomIfOutputSinceLastView: true
  })
}

function expectRowKeptWithoutPaneFocus(): void {
  expect(activationMocks.activateTabAndFocusPane).not.toHaveBeenCalled()
  expect(staleAgentRowMocks.dismissStaleAgentRowByKey).not.toHaveBeenCalled()
}

function expectRevealed(): void {
  expect(activationMocks.activateAndRevealWorktree).toHaveBeenCalledWith('wt-1')
}

describe('WorktreeCardAgents activation', () => {
  beforeEach(() => {
    resetAgentFixture()
    agentStore.agentActivityDisplayMode = 'full'
    agentStore.activeTabId = null
    agentStore.activeTabType = 'editor'
    agentStore.setActiveTab = vi.fn((tabId: string) => {
      agentStore.activeTabId = tabId
    })
    agentStore.setActiveTabType = vi.fn((tabType: string) => {
      agentStore.activeTabType = tabType
    })
    structuredTabIds = new Set()
    structuredActivationMocks.activateStructuredAgentSessionTab.mockImplementation(
      ({ tabId }: { tabId: string }) => structuredTabIds.has(tabId)
    )
  })

  it('activates a projected structured session row through the unified tab path', () => {
    const tabId = 'structured-tab'
    const paneKey = showWorker({ tabId, agentType: 'codex', prompt: 'Structured session' })
    structuredTabIds.add(tabId)

    activateRow(tabId, paneKey)

    expectRevealed()
    expect(structuredActivationMocks.activateStructuredAgentSessionTab).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      tabId
    })
    expectRowKeptWithoutPaneFocus()
  })

  it('tells the owning server which tab a row opens (#12739, #22196)', () => {
    const tabId = 'web-terminal-host-tab'
    const paneKey = showWorker({ tabId, agentType: 'codex', prompt: 'Remote' })
    hydrateTabs(tabId)

    activateRow(tabId, paneKey)

    expect(ownerActivationMocks.activateTerminalTabOnOwner).toHaveBeenCalledWith(
      'wt-1',
      tabId,
      LEAF_A
    )
    expect(activationMocks.activateTabAndFocusPane).toHaveBeenCalledWith(
      tabId,
      LEAF_A,
      expect.anything()
    )
  })

  it('asks the owner to focus a live row whose tab has not reached this window yet', () => {
    const tabId = 'web-terminal-unhydrated'
    const paneKey = showWorker({ tabId, agentType: 'codex', prompt: 'Remote' })

    activateRow(tabId, paneKey)

    expect(ownerActivationMocks.activateTerminalTabOnOwner).toHaveBeenCalledWith(
      'wt-1',
      tabId,
      LEAF_A
    )
    expectRowKeptWithoutPaneFocus()
  })

  it('reveals the worktree and focuses an automation worker row hydrated during reveal', () => {
    const tabId = 'worker-tab'
    const paneKey = showWorker({ tabId, agentType: 'codex', prompt: 'Run automation worker' })
    // Why: activation must use the post-reveal store snapshot, matching tab
    // hydration that arrives while a background worker is being opened.
    activationMocks.activateAndRevealWorktree.mockImplementation(() => hydrateTabs(tabId))

    activateRow(tabId, paneKey)

    expectRevealed()
    expectPaneFocused(tabId, paneKey)
    expect(staleAgentRowMocks.dismissStaleAgentRowByKey).not.toHaveBeenCalled()
  })

  it('reveals the terminal surface through the helper path when activating a hydrated row', async () => {
    const tabId = 'visible-worker-tab'
    const paneKey = showWorker({ tabId, agentType: 'codex', prompt: 'Show full log' })
    hydrateTabs(tabId)
    const actualActivation = await vi.importActual<typeof ActivateTabAndFocusPaneModule>(
      '@/lib/activate-tab-and-focus-pane'
    )
    // Why: keep the component import mocked for call assertions, but delegate
    // this repro to the real helper so it fails if the terminal-surface fix
    // regresses.
    activationMocks.activateTabAndFocusPane.mockImplementation(
      actualActivation.activateTabAndFocusPane
    )

    activateRow(tabId, paneKey)

    expectRevealed()
    expectPaneFocused(tabId, paneKey)
    expect(agentStore.activeTabType).toBe('terminal')
    expect(agentStore.activeTabId).toBe(tabId)
  })

  it('keeps a live worktree-attributed row visible while its tab is hydrating', () => {
    const tabId = 'hydrating-worker-tab'
    const paneKey = showWorker({
      tabId,
      agentType: 'claude',
      prompt: 'Hydrating worker',
      paneKey: makePaneKey(tabId, LEAF_B)
    })

    activateRow(tabId, paneKey)

    expectRevealed()
    expectRowKeptWithoutPaneFocus()
  })

  it('does not pane-focus a fallback terminal when the worker tab is still missing after reveal', () => {
    const tabId = 'worker-tab'
    const fallbackTabId = 'fallback-terminal-tab'
    const paneKey = showWorker({ tabId, agentType: 'codex', prompt: 'Reveal the real worker' })
    // Why: activation may create/select a different terminal before the
    // automation worker hydrates; the row must only pane-focus its exact tab.
    activationMocks.activateAndRevealWorktree.mockImplementation(() => {
      hydrateTabs(fallbackTabId)
      agentStore.activeTabId = fallbackTabId
    })

    activateRow(tabId, paneKey)

    expectRevealed()
    expect(agentStore.activeTabId).toBe(fallbackTabId)
    expectRowKeptWithoutPaneFocus()
  })

  it.each([
    {
      rule: 'dismisses a malformed pane key instead of guessing a terminal pane',
      agentType: 'codex',
      paneKey: 'legacy-pane-key'
    },
    {
      rule: 'dismisses a pane key whose parsed tab does not match the row tab',
      agentType: 'claude',
      paneKey: makePaneKey('other-worker-tab', LEAF_B)
    }
  ])('$rule', ({ agentType, paneKey }) => {
    showWorker({
      tabId: 'worker-tab',
      agentType,
      prompt: 'Broken worker',
      paneKey,
      attributedTo: null
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      activateRow('worker-tab', paneKey)

      expect(activationMocks.activateAndRevealWorktree).not.toHaveBeenCalled()
      expect(activationMocks.activateTabAndFocusPane).not.toHaveBeenCalled()
      expect(staleAgentRowMocks.dismissStaleAgentRowByKey).toHaveBeenCalledWith(paneKey)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('dismisses a missing tab row that is no longer attributed to this worktree', () => {
    const tabId = 'stale-worker-tab'
    const paneKey = showWorker({
      tabId,
      agentType: 'gemini',
      prompt: 'Stale worker',
      attributedTo: 'wt-2'
    })

    activateRow(tabId, paneKey)

    expectRevealed()
    expect(activationMocks.activateTabAndFocusPane).not.toHaveBeenCalled()
    expect(staleAgentRowMocks.dismissStaleAgentRowByKey).toHaveBeenCalledWith(paneKey)
  })

  it('reveals the worktree and focuses a compact automation worker row hydrated during reveal', async () => {
    agentStore.agentActivityDisplayMode = 'compact'
    const tabId = 'compact-worker-tab'
    const paneKey = showWorker({ tabId, agentType: 'gemini', prompt: 'Compact worker' })
    // Why: compact rows share the same activation contract as full rows, so
    // this keeps the test pinned to reveal-time tab hydration.
    activationMocks.activateAndRevealWorktree.mockImplementation(() => hydrateTabs(tabId))
    const host = document.createElement('div')
    document.body.append(host)
    const root: Root = createRoot(host)

    await act(async () => {
      root.render(
        <TooltipProvider>
          <WorktreeCardAgents worktreeId="wt-1" />
        </TooltipProvider>
      )
    })
    const row = host.querySelector('.compact-agent-row')
    expect(row).toBeInstanceOf(HTMLElement)

    await act(async () => {
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expectRevealed()
    expectPaneFocused(tabId, paneKey)
    act(() => root.unmount())
    host.remove()
  })
})

// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import { agentStore, agentView, mockAgent, resetAgentFixture } from './worktree-card-agents-fixture'
import {
  clearWorktreeAgentExpansionStateForTests,
  getWorktreeAgentExpansionCountForTests,
  MAX_PERSISTED_WORKTREE_AGENT_EXPANSIONS,
  seedWorktreeAgentExpansionStateForTests,
  useWorktreeAgentExpansionState
} from './worktree-card-agents-expansion-state'
import WorktreeCardAgents from './WorktreeCardAgents'

vi.mock('./CacheTimer', () => ({
  default: () => null,
  usePromptCacheCountdownForPane: () => null,
  usePromptCacheCountdownStartedAt: () => null
}))

function doneAgent(paneKey: string, prompt: string): DashboardAgentRow {
  return mockAgent({ paneKey, agentType: 'codex', state: 'done', startedAt: 1000, prompt })
}

const mountedRoots: { root: Root; host: HTMLElement }[] = []

async function mountAgents(worktreeId: string): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  mountedRoots.push({ root, host })
  await act(async () => {
    root.render(<WorktreeCardAgents worktreeId={worktreeId} />)
  })
  return host
}

function summaryButton(host: HTMLElement): HTMLButtonElement {
  // The compact multi-agent summary is the only control carrying aria-expanded
  // when the agents are flat (no per-agent child disclosure).
  const button = host.querySelector<HTMLButtonElement>('button[aria-expanded]')
  if (!button) {
    throw new Error('compact agent summary button not found')
  }
  return button
}

describe('WorktreeCardAgents inline-list expansion durability', () => {
  beforeEach(() => {
    resetAgentFixture()
    agentStore.agentActivityDisplayMode = 'compact'
    clearWorktreeAgentExpansionStateForTests()
    agentView.agents = [doneAgent('tab-1:1', 'One'), doneAgent('tab-2:2', 'Two')]
  })

  afterEach(async () => {
    await act(async () => {
      for (const { root, host } of mountedRoots.splice(0)) {
        root.unmount()
        host.remove()
      }
    })
    document.body.innerHTML = ''
    clearWorktreeAgentExpansionStateForTests()
  })

  it('keeps the compact agent summary expanded across a card remount', async () => {
    const host = await mountAgents('wt-remount')
    expect(summaryButton(host).getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      summaryButton(host).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(summaryButton(host).getAttribute('aria-expanded')).toBe('true')

    // Simulate the WorktreeCard remount that a virtualizer recycle or a sibling
    // child-worktrees toggle triggers: fully unmount, then mount a fresh tree
    // for the same worktree. Before the fix this reset the summary to collapsed.
    await act(async () => {
      const first = mountedRoots.shift()!
      first.root.unmount()
      first.host.remove()
    })
    const remounted = await mountAgents('wt-remount')

    expect(summaryButton(remounted).getAttribute('aria-expanded')).toBe('true')
  })

  it('does not leak expansion between different worktrees', async () => {
    const first = await mountAgents('wt-a')
    await act(async () => {
      summaryButton(first).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(summaryButton(first).getAttribute('aria-expanded')).toBe('true')

    const second = await mountAgents('wt-b')
    expect(summaryButton(second).getAttribute('aria-expanded')).toBe('false')
  })
})

describe('worktree-card-agents-expansion-state module cache', () => {
  beforeEach(() => {
    clearWorktreeAgentExpansionStateForTests()
  })

  afterEach(() => {
    clearWorktreeAgentExpansionStateForTests()
  })

  it('persists an expanded lineage parent across a hook remount and toggles independently', async () => {
    function Probe({ worktreeId }: { worktreeId: string }) {
      const { expandedLineageParents, toggleLineageParent } =
        useWorktreeAgentExpansionState(worktreeId)
      return (
        <button
          type="button"
          data-expanded={expandedLineageParents.has('pane-x') ? 'true' : 'false'}
          onClick={() => toggleLineageParent('pane-x')}
        >
          probe
        </button>
      )
    }

    const host = document.createElement('div')
    document.body.append(host)
    let root = createRoot(host)
    await act(async () => {
      root.render(<Probe worktreeId="wt-probe" />)
    })
    const read = () => host.querySelector('button')!.getAttribute('data-expanded')
    expect(read()).toBe('false')

    await act(async () => {
      host.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(read()).toBe('true')

    // Remount the hook consumer: the expanded parent must survive.
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => {
      root.render(<Probe worktreeId="wt-probe" />)
    })
    expect(read()).toBe('true')

    await act(async () => root.unmount())
    host.remove()
  })

  it('drops default (empty) state and bounds the cache with LRU eviction', () => {
    seedWorktreeAgentExpansionStateForTests('wt-default', {
      expandedLineageParents: new Set(),
      expandedIdleChildGroups: new Set(),
      compactRootListExpanded: false
    })
    expect(getWorktreeAgentExpansionCountForTests()).toBe(0)

    for (let i = 0; i < MAX_PERSISTED_WORKTREE_AGENT_EXPANSIONS + 25; i++) {
      seedWorktreeAgentExpansionStateForTests(`wt-${i}`, {
        expandedLineageParents: new Set(),
        expandedIdleChildGroups: new Set(),
        compactRootListExpanded: true
      })
    }
    expect(getWorktreeAgentExpansionCountForTests()).toBe(MAX_PERSISTED_WORKTREE_AGENT_EXPANSIONS)
  })
})

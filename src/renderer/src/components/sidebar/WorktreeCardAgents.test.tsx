import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardAgentRow as DashboardAgentRowData } from '@/components/dashboard/useDashboardData'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import {
  activationMocks,
  agentStore,
  agentView,
  mockAgent,
  resetAgentFixture
} from './worktree-card-agents-fixture'
import WorktreeCardAgents from './WorktreeCardAgents'
import {
  CompactAgentExpansion,
  CompactAgentRow,
  CompactAgentSummaryButton
} from './worktree-card-compact-agents'

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const PROMPT_CACHE = 'Prompt cache expires'
const SINGLE_LINE_ROW = 'flex h-6 items-center gap-1'
const AGENT_ROW = 'data-testid="agent-row"'

vi.mock('./prompt-cache-countdown-clock', () => ({ usePromptCacheCountdownNow: () => 10_000 }))

function renderAgents(): string {
  return renderToStaticMarkup(<WorktreeCardAgents worktreeId="wt-1" />)
}

function renderMode(mode: 'compact' | 'full', agents: DashboardAgentRowData[]): string {
  agentStore.agentActivityDisplayMode = mode
  agentView.agents = agents
  return renderAgents()
}

function lineageOf(depth: number, childCount: number, isFirstSibling = true, isLastSibling = true) {
  return { depth, childCount, isFirstSibling, isLastSibling }
}

function doneAgent(agentType: string, startedAt: number, prompt: string, paneKey?: string) {
  return mockAgent({ paneKey, agentType, state: 'done', startedAt, prompt })
}

function varietyAgents(): DashboardAgentRowData[] {
  return [
    ['tab-1:1', 'codex', 'One'],
    ['tab-1:2', 'codex', 'Two'],
    ['tab-1:3', 'codex', 'Three'],
    ['tab-1:4', 'gemini', 'Four'],
    ['tab-1:5', 'claude', 'Five']
  ].map(([paneKey, agentType, prompt]) =>
    mockAgent({ paneKey, agentType, startedAt: 1000, prompt })
  )
}

const READY_PANE_KEY = `tab-1:${LEAF_A}`
const WORKING_PANE_KEY = `tab-1:${LEAF_B}`

function sendRow(paneKey: string, state: string, now: number) {
  return mockAgent({
    paneKey,
    tabId: 'tab-1',
    agentType: 'codex',
    state,
    startedAt: now,
    stateStartedAt: now,
    prompt: state === 'working' ? 'Busy' : 'Ready',
    lastAssistantMessage: ''
  })
}

function storeAgent(paneKey: string, state: string, prompt: string, now: number): unknown {
  return {
    state,
    prompt,
    updatedAt: now,
    stateStartedAt: now,
    agentType: 'codex',
    paneKey,
    stateHistory: []
  }
}

function activeTargetMode(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'send-1',
    worktreeId: 'wt-1',
    source: 'diff-notes',
    prompt: 'Review this',
    label: 'Send',
    launchSource: 'diff-notes',
    eligiblePaneKeys: [],
    disabledPaneKeys: {},
    status: 'open',
    ...extra
  }
}

function targetStoreState(now: number): Record<string, unknown> {
  return {
    agentStatusByPaneKey: {
      [READY_PANE_KEY]: storeAgent(READY_PANE_KEY, 'done', 'Ready', now),
      [WORKING_PANE_KEY]: storeAgent(WORKING_PANE_KEY, 'working', 'Busy', now)
    },
    tabsByWorktree: {
      'wt-1': [{ id: 'tab-1' }]
    },
    unifiedTabsByWorktree: {},
    terminalLayoutsByTabId: {
      'tab-1': {
        root: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', leafId: '11111111-1111-4111-8111-111111111111' },
          second: { type: 'leaf', leafId: '22222222-2222-4222-8222-222222222222' }
        },
        activeLeafId: '11111111-1111-4111-8111-111111111111',
        expandedLeafId: null,
        ptyIdsByLeafId: {
          '11111111-1111-4111-8111-111111111111': 'pty-1',
          '22222222-2222-4222-8222-222222222222': 'pty-2'
        }
      }
    },
    ptyIdsByTabId: {
      'tab-1': ['pty-1', 'pty-2']
    },
    runtimePaneTitlesByTabId: {}
  }
}

describe('WorktreeCardAgents', () => {
  beforeEach(() => {
    resetAgentFixture()
    agentView.agents = [mockAgent()]
  })

  it('renders ordinary rows in full mode without a child disclosure', () => {
    agentStore.agentActivityDisplayMode = 'full'

    const markup = renderAgents()

    expect(markup).toContain('role="group"')
    expect(markup).toContain('aria-label="Agents"')
    expect(markup).toContain('data-testid="agent-row"')
    expect(markup).not.toContain('<button')
    expect(markup).not.toContain('aria-expanded')
  })

  it('uses compact mode when the display preference is absent', () => {
    agentView.agents = [mockAgent({ agentType: 'codex', startedAt: 1000, prompt: 'Run tests' })]

    const markup = renderAgents()

    expect(markup).toContain('role="group"')
    expect(markup).toContain('Run tests')
    expect(markup).toContain('title="Codex"')
    expect(markup).not.toContain('data-testid="agent-row"')
  })

  it('emphasizes unvisited non-focused compact agent row text', () => {
    agentStore.agentStatusByPaneKey = { 'tab-1:1': { stateStartedAt: 1000 } }

    const markup = renderMode('compact', [
      mockAgent({
        agentType: 'codex',
        startedAt: 1000,
        prompt: 'Run tests',
        lastAssistantMessage: 'Inspecting changes'
      })
    ])

    expect(markup).toContain('<span class="font-semibold text-foreground">Run tests</span>')
    expect(markup).toContain('<span class="text-muted-foreground/65"> - Inspecting changes</span>')
    expect(markup).not.toContain('data-focused-agent-pane="true"')
    expect(markup).not.toContain('<span class="text-foreground">Run tests</span>')
  })

  it('keeps focused compact agent row text legible', () => {
    agentStore.agentStatusByPaneKey = { 'tab-1:1': { stateStartedAt: 1000 } }
    agentView.focusedPaneKey = 'tab-1:1'

    const markup = renderMode('compact', [
      mockAgent({
        agentType: 'codex',
        startedAt: 1000,
        prompt: 'Focused prompt',
        lastAssistantMessage: 'Reading output'
      })
    ])

    expect(markup).toContain('data-focused-agent-pane="true"')
    expect(markup).toContain('<span class="font-semibold text-foreground">Focused prompt</span>')
    expect(markup).toContain('<span class="text-foreground/70"> - Reading output</span>')
    expect(markup).not.toContain('<span class="text-muted-foreground/90">Focused prompt</span>')
  })

  it('shows a matching pane prompt-cache timer before the compact row age', () => {
    const paneKey = makePaneKey('tab-1', LEAF_A)
    agentStore.cacheTimerByKey = { [paneKey]: 10_000 }

    const markup = renderMode('compact', [
      mockAgent({
        paneKey,
        tabId: 'tab-1',
        agentType: 'claude',
        startedAt: 1000,
        prompt: 'Resume Claude'
      })
    ])
    const timerIndex = markup.indexOf('Prompt cache expires in 1:00')
    const ageIndex = markup.indexOf('>now</span>')

    expect(timerIndex).toBeGreaterThanOrEqual(0)
    expect(ageIndex).toBeGreaterThanOrEqual(0)
    expect(timerIndex).toBeLessThan(ageIndex)
  })

  it('does not show a prompt-cache timer on a nonmatching compact row', () => {
    const paneKey = makePaneKey('tab-1', LEAF_A)
    const otherPaneKey = makePaneKey('tab-1', LEAF_B)
    agentStore.cacheTimerByKey = { [otherPaneKey]: 10_000 }

    const markup = renderMode('compact', [
      mockAgent({
        paneKey,
        tabId: 'tab-1',
        agentType: 'claude',
        startedAt: 1000,
        prompt: 'No timer here'
      })
    ])

    expect(markup).toContain('No timer here')
    expect(markup).not.toContain(PROMPT_CACHE)
  })

  it('does not show a prompt-cache timer when the feature is disabled', () => {
    agentStore.settings = { promptCacheTimerEnabled: false, promptCacheTtlMs: 60_000 }
    const paneKey = makePaneKey('tab-1', LEAF_A)
    agentStore.cacheTimerByKey = { [paneKey]: 10_000 }

    const markup = renderMode('compact', [
      mockAgent({
        paneKey,
        tabId: 'tab-1',
        agentType: 'claude',
        startedAt: 1000,
        prompt: 'Disabled timer'
      })
    ])

    expect(markup).toContain('Disabled timer')
    expect(markup).not.toContain(PROMPT_CACHE)
  })

  it('keeps hidden retained compact rows from rendering prompt-cache timers', () => {
    const paneKey = makePaneKey('tab-1', LEAF_A)
    agentStore.cacheTimerByKey = { [paneKey]: 10_000 }

    const markup = renderToStaticMarkup(
      <CompactAgentRow
        agent={mockAgent({
          paneKey,
          tabId: 'tab-1',
          agentType: 'claude',
          startedAt: 1000,
          prompt: 'Collapsed child'
        })}
        now={2000}
        onActivate={vi.fn()}
        cacheTimerActive={false}
      />
    )

    expect(markup).toContain('Collapsed child')
    expect(markup).not.toContain(PROMPT_CACHE)
  })

  it('does not repeat a subagent role used as its compact primary label', () => {
    const markup = renderToStaticMarkup(
      <CompactAgentRow
        agent={mockAgent({
          agentType: 'reviewer',
          rowSource: 'subagent',
          startedAt: 1000,
          prompt: 'reviewer'
        })}
        now={2000}
        onActivate={vi.fn()}
      />
    )

    expect(markup).toContain('reviewer')
    expect(markup).not.toContain(' - Reviewer')
  })

  it('marks only the focused agent row', () => {
    agentView.focusedPaneKey = 'tab-1:2'

    const markup = renderMode('full', [
      mockAgent({ paneKey: 'tab-1:1' }),
      mockAgent({ paneKey: 'tab-1:2' })
    ])

    expect(markup).toContain('data-focused="false"')
    expect(markup).toContain('data-pane-key="tab-1:1"')
    expect(markup).toContain('data-focused="true"')
    expect(markup).toContain('data-pane-key="tab-1:2"')
  })

  it('keeps retained completion rows passive when activated', () => {
    const paneKey = makePaneKey('tab-1', LEAF_A)
    agentStore.tabsByWorktree = { 'wt-1': [{ id: 'tab-1' }] }
    renderMode('full', [mockAgent({ paneKey, rowSource: 'retained', state: 'done' })])
    expect(agentView.rowActivations).toHaveLength(1)
    agentView.rowActivations[0].onActivate('tab-1', paneKey)

    expect(activationMocks.activateAndRevealWorktree).not.toHaveBeenCalled()
    expect(activationMocks.activateTabAndFocusPane).not.toHaveBeenCalled()
    expect(agentStore.dropAgentStatus).not.toHaveBeenCalled()
  })

  it('keeps orchestration child agent rows collapsed under their parent by default', () => {
    const markup = renderMode('full', [
      mockAgent({
        paneKey: 'tab-parent:1',
        lineage: lineageOf(0, 1)
      }),
      mockAgent({
        paneKey: 'tab-child:1',
        state: 'done',
        stateStartedAt: 1500,
        orchestration: { parentPaneKey: 'tab-parent:1' },
        lineage: lineageOf(1, 0)
      })
    ])

    expect(markup).toContain('role="tree"')
    expect(markup).toContain('data-pane-key="tab-parent:1"')
    expect(markup).not.toContain('data-pane-key="tab-child:1"')
    expect(markup).toContain('aria-label="Show 1 child agent"')
    expect(markup).toContain('aria-expanded="false"')
  })

  it('shows orchestration children under a retained parent matched by terminal handle', () => {
    const markup = renderMode('full', [
      mockAgent({
        paneKey: 'tab-parent:1',
        terminalHandle: 'term-parent'
      }),
      mockAgent({
        paneKey: 'tab-child:1',
        state: 'done',
        stateStartedAt: 1500,
        orchestration: { parentTerminalHandle: 'term-parent' }
      })
    ])

    expect(markup).toContain('role="tree"')
    expect(markup).toContain('data-pane-key="tab-parent:1"')
    expect(markup).toContain('aria-label="Show 1 child agent"')
  })

  it('shows orchestration children under a visible coordinator when parent handle is absent', () => {
    const markup = renderMode('full', [
      mockAgent({
        paneKey: 'tab-parent:1',
        terminalHandle: 'term-coordinator'
      }),
      mockAgent({
        paneKey: 'tab-child:1',
        state: 'done',
        stateStartedAt: 1500,
        orchestration: { coordinatorHandle: 'term-coordinator' }
      })
    ])

    expect(markup).toContain('role="tree"')
    expect(markup).toContain('data-pane-key="tab-parent:1"')
    expect(markup).toContain('aria-label="Show 1 child agent"')
  })

  it('keeps partially cyclic orchestration rows visible as flat roots', () => {
    const markup = renderMode('full', [
      mockAgent({ paneKey: 'tab-root:1' }),
      mockAgent({
        paneKey: 'tab-cycle-a:1',
        stateStartedAt: 1200,
        orchestration: { parentPaneKey: 'tab-cycle-b:1' },
        lineage: lineageOf(0, 1, true, false)
      }),
      mockAgent({
        paneKey: 'tab-cycle-b:1',
        state: 'done',
        stateStartedAt: 1300,
        orchestration: { parentPaneKey: 'tab-cycle-a:1' },
        lineage: lineageOf(1, 1, false, true)
      })
    ])

    expect(markup).toContain('data-pane-key="tab-root:1"')
    expect(markup).toContain('data-pane-key="tab-cycle-a:1"')
    expect(markup).toContain('data-pane-key="tab-cycle-b:1"')
    expect(markup).not.toContain('aria-label="Show 1 child agent"')
  })

  it('does not render the labeled wrapper when there are no agent rows', () => {
    agentView.agents = []

    const markup = renderAgents()

    expect(markup).toBe('')
  })

  it('renders a compact summary affordance for two flat agents', () => {
    const markup = renderMode('compact', [
      doneAgent('codex', 1000, 'First agent'),
      doneAgent('claude', 1500, 'Second agent', 'tab-1:2')
    ])

    expect(markup).toContain('All 2 agents done')
    expect(markup).toContain('Expand All 2 agents done')
    expect(markup).not.toContain('title="Codex done"')
    expect(markup).not.toContain('title="Claude done"')
    expect(markup).not.toContain('>2 done<')
    expect(markup).not.toContain('First agent')
    expect(markup).not.toContain('Second agent')
    expect(markup).not.toContain('data-testid="agent-row"')
  })

  it('does not show a prompt-cache timer on a collapsed compact summary row', () => {
    const paneKey = makePaneKey('tab-1', LEAF_A)
    agentStore.cacheTimerByKey = { [paneKey]: 10_000 }

    const markup = renderMode('compact', [
      mockAgent({
        paneKey,
        tabId: 'tab-1',
        agentType: 'codex',
        state: 'done',
        startedAt: 1000,
        prompt: 'First agent'
      }),
      mockAgent({
        paneKey: makePaneKey('tab-1', LEAF_B),
        tabId: 'tab-1',
        agentType: 'claude',
        state: 'done',
        startedAt: 1500,
        prompt: 'Second agent'
      })
    ])

    expect(markup).toContain('All 2 agents done')
    expect(markup).not.toContain(PROMPT_CACHE)
    expect(markup).not.toContain('compact-agent-row')
  })

  const longResult = 'Detailed result. '.repeat(400)

  it.each([
    {
      kind: 'keeps compact agent messages with trusted data image markdown',
      message: `${longResult}\n\n![Image #1](data:image/png;base64,abc123)`
    },
    {
      kind: 'keeps compact agent messages with trusted blob image markdown',
      message: 'Result:\n\n![Image #1](blob:quirky-preview-1)'
    },
    {
      kind: 'keeps reference-style compact agent image markdown',
      message: [
        'Result:',
        '',
        '![Image #1][trusted-screenshot]',
        '',
        '[trusted-screenshot]: data:image/png;base64,abc123 "preview"'
      ].join('\n')
    },
    {
      kind: 'keeps untrusted compact agent image markdown',
      message: `${longResult}\n\n![Image #1](https://example.com/screenshot.png)`
    }
  ])('$kind to the single-line preview', ({ message }) => {
    const markup = renderMode('compact', [
      mockAgent({
        agentType: 'codex',
        state: 'done',
        startedAt: 1000,
        prompt: 'Check screenshot',
        lastAssistantMessage: message
      })
    ])

    expect(markup).toContain('compact-agent-row')
    expect(markup).toContain('group/compact-agent-row')
    expect(markup).toContain(SINGLE_LINE_ROW)
    expect(markup).not.toContain('<img')
    expect(markup).not.toContain('max-h-36')
    expect(markup).not.toContain(AGENT_ROW)
    expect(markup).not.toContain('href="https://example.com/screenshot.png"')
  })

  it('renders a compact summary affordance for multiple flat agents', () => {
    const markup = renderMode('compact', [
      mockAgent({
        agentType: 'codex',
        state: 'waiting',
        startedAt: 1000,
        prompt: 'Pick a layout'
      }),
      mockAgent({
        paneKey: 'tab-1:2',
        agentType: 'claude',
        startedAt: 1500,
        stateStartedAt: 1500,
        prompt: 'Run tests'
      }),
      mockAgent({
        paneKey: 'tab-1:3',
        agentType: 'gemini',
        state: 'done',
        startedAt: 1700,
        stateStartedAt: 1700,
        prompt: 'Review spacing'
      })
    ])

    expect(markup).toContain('aria-expanded="false"')
    expect(markup).toContain('-space-x-0.5')
    expect(markup).toContain('inline-flex size-4 items-center justify-center')
    expect(markup).toContain('width="13"')
    expect(markup).toContain('3 agents: 1 waiting, 1 working, 1 done')
    expect(markup).toContain('Expand 3 agents: 1 waiting, 1 working, 1 done')
    expect(markup).not.toContain('title="Codex waiting"')
    expect(markup).not.toContain('title="Claude working"')
    expect(markup).not.toContain('title="Gemini done"')
    expect(markup).not.toContain('data-testid="agent-row"')
  })

  it('avoids repeating the total when every compact summary agent has the same state', () => {
    const markup = renderMode('compact', [
      doneAgent('codex', 1000, 'One'),
      doneAgent('claude', 1500, 'Two', 'tab-1:2'),
      doneAgent('gemini', 1700, 'Three', 'tab-1:3')
    ])

    expect(markup).toContain('All 3 agents done')
    expect(markup).toContain('Expand All 3 agents done')
    expect(markup).not.toContain('3 agents: 3 done')
    expect(markup).not.toContain('>+3<')
  })

  it('prioritizes agent varieties in compact summary icons', () => {
    agentStore.agentActivityDisplayMode = 'compact'
    agentView.agents = varietyAgents()

    const markup = renderAgents()
    const iconTitles = [...markup.matchAll(/title="([^"]+)"/g)].map((match) => match[1])

    // Variety icons stay identity-free; the state label belongs to the shared tooltip.
    expect(iconTitles).toEqual([])
    expect(markup).toContain('>Working<')
    expect(markup).not.toContain('>5 working<')
    expect(markup).toContain('>+2<')
  })

  it('rotates the compact summary chevron when collapsed', () => {
    const agents = [
      mockAgent({ paneKey: 'tab-1:1', agentType: 'codex', startedAt: 1000, prompt: 'One' })
    ]

    const markup = renderToStaticMarkup(
      <CompactAgentSummaryButton
        agents={agents}
        subjectLabel="1 agent"
        expanded={false}
        onToggle={vi.fn()}
      />
    )

    expect(markup).toContain('aria-expanded="false"')
    expect(markup).toContain(
      'lucide-chevron-down size-3 shrink-0 transition-transform duration-150 -rotate-90'
    )
  })

  it('uses a neutral compact summary label while expanded', () => {
    const agents = varietyAgents()

    const markup = renderToStaticMarkup(
      <CompactAgentSummaryButton
        agents={agents}
        subjectLabel="5 agents"
        expanded
        onToggle={vi.fn()}
      />
    )

    expect(markup).toContain('aria-expanded="true"')
    expect(markup).toContain('Collapse 5 agents')
    expect(markup).toContain('compact-agent-summary-button-expanded')
    expect(markup).toContain('>5 agents<')
    expect(markup).not.toContain('>+2<')
    expect(markup).not.toContain('Expand All 5 agents working')
  })

  it('can slightly indent expanded compact summary content', () => {
    const markup = renderToStaticMarkup(
      <CompactAgentExpansion expanded contentClassName="pl-1">
        <div>Agent row</div>
      </CompactAgentExpansion>
    )

    expect(markup).toContain('compact-agent-expansion-content flex flex-col gap-0.5 pt-0.5 pl-1')
  })

  it('summarizes compact lineage by parent rows before revealing children', () => {
    const markup = renderMode('compact', [
      mockAgent({
        paneKey: 'tab-parent-a:1',
        agentType: 'codex',
        startedAt: 1000,
        prompt: 'Parent A'
      }),
      mockAgent({
        paneKey: 'tab-child-a:1',
        agentType: 'claude',
        state: 'done',
        startedAt: 1100,
        stateStartedAt: 1100,
        prompt: 'Child A',
        orchestration: { parentPaneKey: 'tab-parent-a:1' }
      }),
      mockAgent({
        paneKey: 'tab-parent-b:1',
        agentType: 'gemini',
        state: 'waiting',
        startedAt: 1200,
        stateStartedAt: 1200,
        prompt: 'Parent B'
      }),
      mockAgent({
        paneKey: 'tab-child-b:1',
        agentType: 'codex',
        startedAt: 1300,
        stateStartedAt: 1300,
        prompt: 'Child B',
        orchestration: { parentPaneKey: 'tab-parent-b:1' }
      }),
      mockAgent({
        paneKey: 'tab-parent-c:1',
        agentType: 'codex',
        state: 'done',
        startedAt: 1400,
        stateStartedAt: 1400,
        prompt: 'Parent C'
      })
    ])

    expect(markup).toContain('data-compact-agent-list="true"')
    expect(markup).toContain('role="tree"')
    expect(markup).toContain('3 agents: 1 waiting, 1 working, 1 done')
    expect(markup).not.toContain('title="Gemini waiting"')
    expect(markup).not.toContain('title="Codex working"')
    expect(markup).not.toContain('title="Codex done"')
    expect(markup).not.toContain('Parent A')
    expect(markup).not.toContain('Child A')
    expect(markup).not.toContain('compact-agent-row')
  })
})

describe('WorktreeCardAgents send targets', () => {
  beforeEach(() => {
    resetAgentFixture()
    const now = Date.now()
    agentView.agents = [
      sendRow(READY_PANE_KEY, 'done', now),
      sendRow(WORKING_PANE_KEY, 'working', now)
    ]
    Object.assign(agentStore, targetStoreState(now), {
      agentActivityDisplayMode: 'full',
      agentSendPopoverTargetMode: activeTargetMode()
    })
  })

  it('marks eligible active-worktree rows including working send targets', () => {
    const markup = renderAgents()

    expect(markup).toContain('data-agent-send-target="eligible"')
    expect(markup).toContain(`data-pane-key="${READY_PANE_KEY}"`)
    expect(markup).toContain(`data-pane-key="${WORKING_PANE_KEY}"`)
    expect(markup).toContain('data-has-send-handler="true"')
  })

  it('disables rows whose live pane title needs permission', () => {
    const now = Date.now()
    agentView.agents = [sendRow(WORKING_PANE_KEY, 'working', now)]
    Object.assign(agentStore, targetStoreState(now), {
      runtimePaneTitlesByTabId: {
        'tab-1': {
          2: 'Codex - action required'
        }
      },
      agentSendPopoverTargetMode: activeTargetMode()
    })

    const markup = renderAgents()

    expect(markup).toContain('data-agent-send-target="disabled"')
    expect(markup).toContain('data-disabled-reason="Agent needs permission"')
    expect(markup).toContain(`data-pane-key="${WORKING_PANE_KEY}"`)
  })

  it('leaves other worktree rows in ordinary mode during target selection', () => {
    Object.assign(agentStore, {
      agentStatusByPaneKey: {},
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      ptyIdsByTabId: {},
      agentSendPopoverTargetMode: activeTargetMode({ worktreeId: 'wt-other' })
    })

    const markup = renderAgents()

    expect(markup).toContain(`data-pane-key="${READY_PANE_KEY}"`)
    expect(markup).not.toContain('data-agent-send-target="eligible"')
    expect(markup).not.toContain('data-agent-send-target="disabled"')
    expect(markup).toContain('data-has-send-handler="false"')
  })

  it('marks the currently sending row', () => {
    const now = Date.now()
    agentView.agents = [sendRow(READY_PANE_KEY, 'done', now)]
    Object.assign(agentStore, targetStoreState(now), {
      agentSendPopoverTargetMode: activeTargetMode({
        eligiblePaneKeys: [READY_PANE_KEY],
        status: 'sending',
        sendingPaneKey: READY_PANE_KEY
      })
    })

    const markup = renderAgents()

    expect(markup).toContain('data-agent-send-target="sending"')
    expect(markup).toContain('data-disabled-reason="Sending..."')
    expect(markup).toContain(`data-pane-key="${READY_PANE_KEY}"`)
  })

  it('marks compact active-worktree rows as send targets in the default row UI', () => {
    agentStore.agentActivityDisplayMode = 'compact'

    const markup = renderAgents()

    expect(markup).toContain('data-agent-send-target="eligible"')
    expect(markup).not.toContain('data-agent-send-target="disabled"')
    expect(markup).not.toContain('title="Agent is working"')
  })
})

import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import type { TerminalLayoutSnapshot, TerminalTab } from '../../../../shared/terminal-tab-types'
import { QUIRKY_DISPATCH_PROMPT_LEAD_LINE } from '../../../../shared/quirky-dispatch-status-prompt'
import { deriveGeneratedTabTitle } from '../../../../shared/agent-tab-title'
import { dashboardPromptText, rowConversationName, rowTask } from './dashboard-card-labels'
import type { DashboardAgentRow } from './useDashboardData'

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const TAB_ID = 'tab-1'
const TAB: TerminalTab = {
  id: TAB_ID,
  ptyId: 'pty-1',
  worktreeId: 'wt-1',
  title: '\u2733 Linear work log',
  customTitle: null,
  aiVaultTitle: { agent: 'claude', sessionId: 'session-a', title: 'Provider title' },
  color: null,
  sortOrder: 0,
  createdAt: 0
}
const LAYOUT: TerminalLayoutSnapshot = {
  root: {
    type: 'split',
    direction: 'horizontal',
    first: { type: 'leaf', leafId: LEAF_A },
    second: { type: 'leaf', leafId: LEAF_B }
  },
  activeLeafId: LEAF_A,
  expandedLeafId: null
}

function row(leafId: string, sessionId: string): DashboardAgentRow {
  const paneKey = makePaneKey(TAB_ID, leafId)
  const entry: AgentStatusEntry = {
    state: 'working',
    prompt: '',
    updatedAt: 0,
    stateStartedAt: 0,
    stateHistory: [],
    agentType: 'claude',
    paneKey,
    providerSession: { key: 'session_id', id: sessionId }
  }
  return { paneKey, entry, tab: TAB, agentType: 'claude', state: 'working', startedAt: 0 }
}

const DISPATCH_PROMPT = `${QUIRKY_DISPATCH_PROMPT_LEAD_LINE}
<pasted_content id="brief">
You are working inside Quirky, a multi-agent IDE. You are a dispatched worker.
Your task ID is: task-1

=== CLI COMMANDS ===
quirky orchestration send --to parent

=== TASK ===
Snooze a change, web page
</pasted_content>`

function taskRow(
  prompt: string,
  tabOverrides: Partial<TerminalTab> = {},
  entryOverrides: Partial<AgentStatusEntry> = {}
): DashboardAgentRow {
  const agent = row(LEAF_A, 'session-a')
  return {
    ...agent,
    tab: { ...TAB, aiVaultTitle: undefined, ...tabOverrides },
    entry: { ...agent.entry, prompt, ...entryOverrides }
  }
}

describe('dashboard task text', () => {
  it('extracts the job from a pasted coordinator brief', () => {
    expect(rowTask(taskRow(DISPATCH_PROMPT))).toBe('Snooze a change, web page')
    expect(dashboardPromptText({ prompt: DISPATCH_PROMPT })).toBe('Snooze a change, web page')
  })

  it('keeps the task title ahead of the worker display name and instructions', () => {
    expect(
      rowTask(
        taskRow(
          DISPATCH_PROMPT,
          {},
          {
            orchestration: {
              taskId: 'task-1',
              dispatchId: 'dispatch-1',
              taskTitle: 'Snooze a change, web page',
              displayName: 'Frontend worker'
            }
          }
        )
      )
    ).toBe('Snooze a change, web page')
  })

  it('ignores task metadata when the prompt identifies a different dispatch', () => {
    const prompt =
      'You are working inside Quirky, a multi-agent IDE. Your task ID is: task-2 === TASK === Share layouts'
    expect(
      rowTask(
        taskRow(
          prompt,
          {},
          {
            orchestration: {
              taskId: 'task-1',
              dispatchId: 'dispatch-1',
              taskTitle: 'Snooze a change, web page'
            }
          }
        )
      )
    ).toBe('Share layouts')
  })

  it('retains runtime task labels when the prompt does not identify a dispatch', () => {
    expect(
      rowTask(
        taskRow(
          'Check the result',
          {},
          {
            orchestration: {
              taskId: 'task-1',
              dispatchId: 'dispatch-1',
              taskTitle: 'Snooze a change, web page'
            }
          }
        )
      )
    ).toBe('Snooze a change, web page')
  })

  it.each([
    `From the user's avatar. The user asked: "Share layouts"`,
    `From the user’s avatar.\nThe user asked: “Share layouts”`,
    `From the user's avatar. The user asked for you, Pi-Bolt: "Share layouts"`
  ])('shows the request rather than the avatar wrapper: %s', (prompt) => {
    expect(dashboardPromptText({ prompt })).toBe('Share layouts')
  })

  it.each([
    QUIRKY_DISPATCH_PROMPT_LEAD_LINE,
    'You are working inside Quirky, a multi-agent IDE.',
    "From the user's avatar. The user asked:",
    'Carry out this task from my Quirky',
    'From the user s avatar'
  ])('does not invent a job when only boilerplate survives: %s', (prompt) => {
    expect(dashboardPromptText({ prompt })).toBe('')
  })

  it('leaves ordinary user text alone', () => {
    const prompt = "Explain why the message says From the user's avatar."
    expect(dashboardPromptText({ prompt })).toBe(prompt)
  })
})

describe('rowConversationName', () => {
  it.each([
    QUIRKY_DISPATCH_PROMPT_LEAD_LINE,
    deriveGeneratedTabTitle(QUIRKY_DISPATCH_PROMPT_LEAD_LINE),
    deriveGeneratedTabTitle('You are working inside Quirky, a multi-agent IDE.'),
    "From the user's avatar. The user asked...",
    deriveGeneratedTabTitle("From the user's avatar. The user asked: Share layouts")
  ])('replaces inferred handoff titles with the dispatched job: %s', (title) => {
    const agent = taskRow(DISPATCH_PROMPT, { title: title ?? '', generatedTitle: title ?? '' })
    expect(rowConversationName(agent, true, undefined, undefined)).toBe('Snooze a change, web page')
  })

  it('does not revive a stale job label after the worker moves to another task', () => {
    const agent = taskRow(
      'You are working inside Quirky, a multi-agent IDE. Your task ID is: task-2 === TASK === Share layouts',
      { title: QUIRKY_DISPATCH_PROMPT_LEAD_LINE },
      {
        orchestration: {
          taskId: 'task-1',
          dispatchId: 'dispatch-1',
          taskTitle: 'Snooze a change, web page'
        }
      }
    )
    expect(rowConversationName(agent, false, undefined, undefined)).toBe('Share layouts')
  })

  it('uses the avatar request when no shorter job label is available', () => {
    const title = `From the user's avatar. The user asked: "Share layouts"`
    const agent = taskRow(title, { title })
    expect(rowConversationName(agent, false, undefined, undefined)).toBe('Share layouts')
  })

  it('leaves the worktree fallback available when a handoff has no task body', () => {
    const agent = taskRow(QUIRKY_DISPATCH_PROMPT_LEAD_LINE, {
      title: QUIRKY_DISPATCH_PROMPT_LEAD_LINE
    })
    expect(rowConversationName(agent, false, undefined, undefined)).toBeUndefined()
  })

  it('uses task metadata when there is no conversation name', () => {
    const agent = taskRow(
      DISPATCH_PROMPT,
      { title: 'Agent' },
      {
        orchestration: {
          taskId: 'task-1',
          dispatchId: 'dispatch-1',
          taskTitle: 'Snooze a change, web page'
        }
      }
    )
    expect(rowConversationName(agent, false, undefined, undefined)).toBe(
      'Snooze a change, web page'
    )
  })

  it.each([
    { customTitle: QUIRKY_DISPATCH_PROMPT_LEAD_LINE },
    { quickCommandLabel: QUIRKY_DISPATCH_PROMPT_LEAD_LINE },
    {
      aiVaultTitle: {
        agent: 'claude' as const,
        sessionId: 'session-a',
        kind: 'named' as const,
        title: QUIRKY_DISPATCH_PROMPT_LEAD_LINE
      }
    }
  ])('preserves an explicitly chosen name even if it resembles a handoff', (tabOverrides) => {
    const agent = taskRow(DISPATCH_PROMPT, tabOverrides)
    expect(rowConversationName(agent, false, undefined, undefined)).toBe(
      QUIRKY_DISPATCH_PROMPT_LEAD_LINE
    )
  })

  it('publishes a provider title only for the split-pane session that owns it', () => {
    const paneTitles = { 1: '\u2733 Linear work log', 2: '\u2733 Redis cache strategy' }

    expect(rowConversationName(row(LEAF_A, 'session-a'), false, LAYOUT, paneTitles)).toBe(
      'Provider title'
    )
    expect(rowConversationName(row(LEAF_B, 'session-b'), false, LAYOUT, paneTitles)).toBe(
      'Redis cache strategy'
    )
  })
})

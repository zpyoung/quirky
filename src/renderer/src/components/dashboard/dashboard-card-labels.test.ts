import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import type { TerminalLayoutSnapshot, TerminalTab } from '../../../../shared/terminal-tab-types'
import { QUIRKY_DISPATCH_PROMPT_LEAD_LINE } from '../../../../shared/quirky-dispatch-status-prompt'
import { deriveGeneratedTabTitle } from '../../../../shared/agent-tab-title'
import { normalizePromptField } from '../../../../shared/agent-status-field-normalization'
import { dashboardPromptText, rowConversationName, rowTask } from './dashboard-card-labels'
import type { DashboardAgentRow } from './useDashboardData'
import { formatScreenContextEnvelope } from '../../../../shared/avatar/avatar-envelopes'
import {
  BOARD_USER_REQUEST,
  ROLE_BOARD_DELIVERIES
} from '../../../../../tests/fixtures/agent-board-delivery-text'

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
    updatedAt: 100,
    stateStartedAt: 100,
    stateHistory: [],
    agentType: 'claude',
    paneKey,
    providerSession: { key: 'session_id', id: sessionId }
  }
  return { paneKey, entry, tab: TAB, agentType: 'claude', state: 'working', startedAt: 100 }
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
    `<pasted_content id="62ff"> From the user's avatar. WRK6-9 (project:github:zpyoung/workday-shopscout; don't file another). The user asked: "ShopScout: when I ask for something I asked for before, tell`,
    normalizePromptField(
      `<pasted_content id="62ff">\nFrom the user's avatar. WRK6-9. The user asked: "ShopScout: when I ask for something I asked for before, tell\n</pasted_content id="62ff">`
    )
  ])('extracts the request after issue context in a folded or truncated paste', (prompt) => {
    expect(dashboardPromptText({ prompt })).toBe(
      'ShopScout: when I ask for something I asked for before, tell'
    )
  })

  it.each([
    `From your avatar: From the user's avatar. Thanks, I have your check. The user asked: "Give a repository my own name"`,
    normalizePromptField(
      `<pasted_content id="de68">\nFrom your avatar:\nFrom the user's avatar. The user asked: "Give a repository my own name"\n</pasted_content id="de68">`
    ),
    'From your avatar: Give a repository my own name'
  ])('removes the transport header before finding the avatar request', (prompt) => {
    expect(dashboardPromptText({ prompt })).toBe('Give a repository my own name')
  })

  it.each([
    `From the user's avatar. The user says: "Check Hard layouts"`,
    `From the user's avatar. The user said of PR #33: "Check Hard layouts"`
  ])('keeps avatar corrections as readable requests', (prompt) => {
    expect(dashboardPromptText({ prompt })).toBe('Check Hard layouts')
  })

  it.each(['<', '</', '</p', '</pasted_con', '</pasted_content id="brief'])(
    'omits a closing paste tag cut at %s by the status limit',
    (fragment) => {
      const prefix = `<pasted_content id="brief"> From the user's avatar. The user asked: "`
      const request = 'Compare prices'.padEnd(200 - prefix.length - 2 - fragment.length, '.')
      const prompt = normalizePromptField(`${prefix}${request}"\n</pasted_content id="brief">`)
      expect(prompt.endsWith(fragment)).toBe(true)
      expect(dashboardPromptText({ prompt })).toBe(request)
    }
  )

  it('removes paste tags from ordinary task previews without stripping literal tags in prose', () => {
    expect(
      dashboardPromptText({
        prompt: '<pasted_content id="brief">\nShare layouts\n</pasted_content>'
      })
    ).toBe('Share layouts')
    const prompt = 'Explain what <pasted_content id="brief"> means'
    expect(dashboardPromptText({ prompt })).toBe(prompt)
  })

  it.each([
    QUIRKY_DISPATCH_PROMPT_LEAD_LINE,
    'Read and carry out the brief at /workspace/workstreams/give-a-repository-my-own-name/brief.build.md',
    '<pasted_content id="62ff"> From the user\'s avatar. WRK6-9 (project:github:zpyoung/workday-shopscout)',
    'From your avatar:',
    'You are working inside Quirky, a multi-agent IDE.',
    "You are the user's avatar: their one way into everything running in Quirky.",
    "From the user's avatar. The user asked:",
    'Carry out this task from my Quirky',
    'From the user s avatar'
  ])('does not invent a job when only boilerplate survives: %s', (prompt) => {
    expect(dashboardPromptText({ prompt })).toBe('')
  })

  it('keeps the request after a complete screen envelope and hides context-only turns', () => {
    const context = formatScreenContextEnvelope({
      windowId: 'a19c99ff-6662-4785-9b53-38ed1ae9a6f2',
      label: 'wrk2-19-week-goal-service · workday-digest-service · editor',
      view: 'terminal',
      worktreeId: 'wrk2-19-week-goal-service',
      hostId: 'local',
      tab: null,
      file: null
    })
    expect(dashboardPromptText({ prompt: `${context}\nCheck the builders` })).toBe(
      'Check the builders'
    )
    expect(dashboardPromptText({ prompt: context })).toBe('')
    expect(dashboardPromptText({ prompt: 'Explain <screen-context> in the transcript' })).toBe(
      'Explain <screen-context> in the transcript'
    )
  })

  it.each(ROLE_BOARD_DELIVERIES)('omits the role briefing for $title', ({ title, prompt }) => {
    const agent = taskRow(prompt, { title })
    expect(dashboardPromptText(agent.entry)).toBe('')
    expect(rowTask(agent)).toBe('')
    expect(rowConversationName(agent, false, undefined, undefined)).toBe(title)
  })

  it('keeps a user request that mentions a role briefing', () => {
    expect(dashboardPromptText(BOARD_USER_REQUEST)).toBe(BOARD_USER_REQUEST.prompt)
  })

  it('leaves ordinary user text alone', () => {
    const prompt = "Explain why the message says From the user's avatar."
    expect(dashboardPromptText({ prompt })).toBe(prompt)
  })
})

describe('rowConversationName', () => {
  it.each([false, true])('keeps the avatar identity with generated titles %s', (generated) => {
    const agent = taskRow('Check the builders', { title: 'Avatar' })
    const workspace = {
      worktreeName: 'Avatar',
      repoName: 'Avatar',
      path: '/profile/fork-avatar/home'
    }
    expect(rowConversationName(agent, generated, undefined, undefined, workspace)).toBe('Avatar')
    expect(
      rowConversationName(
        taskRow('Check the builders', { customTitle: 'My assistant' }),
        generated,
        undefined,
        undefined,
        workspace
      )
    ).toBe('My assistant')
    expect(dashboardPromptText(agent.entry)).toBe('Check the builders')
  })

  it('leaves bot job names alone in their own home folders', () => {
    expect(
      rowConversationName(
        taskRow('Check the builders', { title: 'Review waiting pull requests' }),
        false,
        undefined,
        undefined,
        {
          worktreeName: 'Daily helper',
          repoName: 'Bots',
          path: '/profile/fork-bots/homes/daily-helper'
        }
      )
    ).toBe('Review waiting pull requests')
  })

  it('does not treat an ordinary project called Avatar as the avatar home', () => {
    expect(
      rowConversationName(
        taskRow('Check the builders', { title: 'Avatar' }),
        false,
        undefined,
        undefined,
        {
          worktreeName: 'Avatar',
          repoName: 'Avatar',
          path: '/projects/Avatar'
        }
      )
    ).toBe('Check the builders')
  })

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

  it.each([
    {
      taskId: 'task_d70e9b68236e',
      dispatchId: 'dispatch-1',
      taskTitle: 'WRK2-20: show muted repos on week page'
    },
    { taskId: 'task_d70e9b68236e', dispatchId: 'dispatch-1' },
    undefined
  ])('replaces a worker launch code with its job, including on older hosts', (orchestration) => {
    const prompt = DISPATCH_PROMPT.replace('task-1', 'task_d70e9b68236e').replace(
      'Snooze a change, web page',
      'WRK2-20: show muted repos on week page'
    )
    const agent = taskRow(
      prompt,
      {
        customTitle: 'worker-task_d70e9b68236e',
        title: 'worker-task_d70e9b68236e',
        generatedTitle: deriveGeneratedTabTitle('WRK2-20: show muted repos on week page')
      },
      { orchestration }
    )
    for (const generatedTitlesEnabled of [false, true]) {
      expect(rowConversationName(agent, generatedTitlesEnabled, undefined, undefined)).toBe(
        'WRK2-20: show muted repos on week page'
      )
    }
  })

  it('recognizes a launch title from a known task even without the legacy task-id format', () => {
    const agent = taskRow(
      DISPATCH_PROMPT,
      { customTitle: 'worker-task-1', title: 'worker-task-1' },
      { orchestration: { taskId: 'task-1', dispatchId: 'dispatch-1' } }
    )
    expect(rowConversationName(agent, false, undefined, undefined)).toBe(
      'Snooze a change, web page'
    )
  })

  it('leaves the workspace fallback available when a launch code has no job text', () => {
    const agent = taskRow(QUIRKY_DISPATCH_PROMPT_LEAD_LINE, {
      customTitle: 'worker-task_d70e9b68236e',
      title: 'worker-task_d70e9b68236e',
      generatedTitle: 'worker-task_d70e9b68236e'
    })
    expect(rowConversationName(agent, true, undefined, undefined)).toBeUndefined()
  })

  it.each([
    { customTitle: 'Week page helper' },
    { quickCommandLabel: 'Week page command' },
    {
      aiVaultTitle: {
        agent: 'claude' as const,
        sessionId: 'session-a',
        kind: 'named' as const,
        title: 'Week page session'
      }
    }
  ])('keeps a chosen name ahead of a worker launch code and task text', (overrides) => {
    const agent = taskRow(DISPATCH_PROMPT, {
      customTitle: 'worker-task_d70e9b68236e',
      title: 'worker-task_d70e9b68236e',
      ...overrides
    })
    expect(rowConversationName(agent, false, undefined, undefined)).toBe(
      overrides.customTitle ?? overrides.quickCommandLabel ?? overrides.aiVaultTitle?.title
    )
  })

  it('keeps a custom worker-like name that does not match the known task', () => {
    const agent = taskRow(
      DISPATCH_PROMPT,
      { customTitle: 'worker-task_d70e9b68236e' },
      { orchestration: { taskId: 'task-1', dispatchId: 'dispatch-1' } }
    )
    expect(rowConversationName(agent, false, undefined, undefined)).toBe('worker-task_d70e9b68236e')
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

  it.each([
    `<pasted_content id="62ff"> From the user's avatar. WRK6-9 (project:github:zpyoung/workday-sho...`,
    deriveGeneratedTabTitle(`<pasted_content id="62ff"> From the user's avatar. WRK6-9`),
    `From your avatar: From the user's avatar. Thanks, I have your check...`,
    deriveGeneratedTabTitle(`From your avatar: From the user's avatar. Thanks, I have your check`)
  ])('replaces a wrapped inferred title with the live job: %s', (title) => {
    const agent = taskRow(
      `<pasted_content id="62ff"> From the user's avatar. WRK6-9. The user asked: "Compare prices"`,
      { title: title ?? '', generatedTitle: title ?? '' }
    )
    expect(rowConversationName(agent, true, undefined, undefined)).toBe('Compare prices')
  })

  it('uses the workspace fallback instead of a brief file path', () => {
    const prompt =
      'Read and carry out the brief at /workspace/workstreams/give-a-repository-my-own-name/brief.build.md'
    const agent = taskRow(prompt, {
      title: prompt,
      generatedTitle: deriveGeneratedTabTitle(prompt)
    })
    expect(rowConversationName(agent, true, undefined, undefined)).toBeUndefined()
    expect(rowTask(agent)).toBe('')
  })

  it('uses a runtime job label when the worker received only a brief file path', () => {
    const prompt = 'Read and carry out the brief at /workspace/brief.build.md'
    const agent = taskRow(
      prompt,
      { title: prompt },
      {
        orchestration: { taskId: 'task-1', dispatchId: 'dispatch-1', taskTitle: 'Repository names' }
      }
    )
    expect(rowConversationName(agent, false, undefined, undefined)).toBe('Repository names')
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

  it.each([
    '<pasted_content id="62ff"> My chosen title',
    'From your avatar: My chosen title',
    'Read and carry out the brief at /workspace/brief.build.md'
  ])('keeps chosen names intact even when they resemble delivery instructions: %s', (title) => {
    const overrides: Partial<TerminalTab>[] = [
      { customTitle: title },
      { quickCommandLabel: title },
      { aiVaultTitle: { agent: 'claude', sessionId: 'session-a', kind: 'named', title } }
    ]
    for (const tabOverrides of overrides) {
      expect(
        rowConversationName(taskRow(DISPATCH_PROMPT, tabOverrides), false, undefined, undefined)
      ).toBe(title)
    }
  })

  it.each([
    { customTitle: 'let me pin a' },
    { quickCommandLabel: 'let me pin a' },
    {
      aiVaultTitle: {
        agent: 'claude' as const,
        sessionId: 'session-a',
        title: 'let me pin a',
        kind: 'named' as const
      }
    }
  ])('keeps chosen names even when they match a provisional prompt', (overrides) => {
    expect(
      rowConversationName(
        taskRow('let me pin a', { title: 'let me pin a', ...overrides }),
        false,
        undefined,
        undefined,
        { worktreeName: 'wrk5-5-pin-a-message', repoName: 'Group chat' }
      )
    ).toBe('let me pin a')
  })

  it.each([
    { title: 'let me pin a', workspaceName: 'wrk5-5-pin-a-message' },
    { title: 'pando remove tel', workspaceName: 'wrk4-20-remove-says-space-freed' }
  ])(
    'uses the workspace job instead of the early native prompt seed "$title"',
    ({ title, workspaceName }) => {
      expect(
        rowConversationName(taskRow(title, { title }), false, undefined, undefined, {
          worktreeName: workspaceName,
          repoName: 'Project'
        })
      ).toBeUndefined()
    }
  )

  it('uses the workspace instead of a provider fallback prompt', () => {
    const agent = taskRow('Check progress', {
      aiVaultTitle: {
        agent: 'claude',
        sessionId: 'session-a',
        kind: 'fallback',
        title: 'pando remove tel'
      }
    })
    expect(
      rowConversationName(agent, false, undefined, undefined, {
        worktreeName: 'wrk4-20-remove-says-space-freed',
        repoName: 'Pando'
      })
    ).toBeUndefined()
  })

  it.each([
    {
      prompt: 'Check merged worktrees before removing them',
      expected: 'Check merged worktrees before removing them'
    },
    { prompt: "From the user's avatar.", expected: 'Runewright' }
  ])(
    'names a primary-workspace card from the request or project: $expected',
    ({ prompt, expected }) => {
      expect(
        rowConversationName(taskRow(prompt, { title: 'main' }), false, undefined, undefined, {
          worktreeName: 'main',
          repoName: 'Runewright'
        })
      ).toBe(expected)
    }
  )

  it('hides a question reply reported as a title and prompt by an older host', () => {
    const reply = '<send_user_message_question_reply> [{"answer":"One agent"}]'
    const agent = taskRow(reply, { title: reply })
    expect(
      rowConversationName(agent, false, undefined, undefined, {
        worktreeName: 'watch-quiet-hours',
        repoName: 'ShopScout'
      })
    ).toBeUndefined()
    expect(rowTask(agent)).toBe('')
    expect(dashboardPromptText(agent.entry)).toBe('')
  })

  it('uses the workspace when the enabled generated title only capitalizes a prompt fragment', () => {
    const prompt = 'let me pin a'
    const agent = taskRow(prompt, {
      title: 'Codex',
      generatedTitle: deriveGeneratedTabTitle(prompt)
    })
    expect(
      rowConversationName(agent, true, undefined, undefined, {
        worktreeName: 'wrk5-5-pin-a-message',
        repoName: 'Group chat'
      })
    ).toBeUndefined()
  })

  it('prefers the dispatch job over a provisional native title', () => {
    const agent = taskRow(
      DISPATCH_PROMPT,
      { title: 'Build the snooze' },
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

import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status-types'
import type { DashboardCard, DashboardSnapshot } from '../../../../shared/dashboard-snapshot'
import { patchDashboardSnapshotFromAgentStatus } from './dashboard-agent-status-patch'
import {
  AVATAR_BOARD_DELIVERIES,
  BOARD_USER_REQUEST,
  ROLE_BOARD_DELIVERIES
} from '../../../../../tests/fixtures/agent-board-delivery-text'

function card(overrides: Partial<DashboardCard> = {}): DashboardCard {
  return {
    paneKey: 'tab-1:leaf-1',
    ptyId: 'pty-1',
    agentType: 'codex',
    bucket: 'working',
    dotState: 'working',
    task: 'old task',
    repoId: 'repo-1',
    worktreeId: 'worktree-1',
    tabId: 'tab-1',
    leafId: 'leaf-1',
    repoName: 'Repo',
    worktreeName: 'Worktree',
    startedAt: 100,
    finishedAt: null,
    stateChangedAt: 100,
    statusUpdatedAt: 150,
    unseen: false,
    ...overrides
  }
}

function event(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: 'tab-1:leaf-1',
    state: 'blocked',
    prompt: 'Need a decision',
    connectionId: null,
    receivedAt: 300,
    stateStartedAt: 250,
    interactivePrompt: '{"question":"Continue?"}',
    ...overrides
  }
}

function snapshot(cards: DashboardCard[] = [card()]): DashboardSnapshot {
  return { generatedAt: 200, cards }
}

describe('patchDashboardSnapshotFromAgentStatus', () => {
  it('patches one known card without rebuilding the dashboard topology', () => {
    const original = snapshot([card(), card({ paneKey: 'tab-2:leaf-2' })])
    const result = patchDashboardSnapshotFromAgentStatus(original, event())

    expect(result.matched).toBe(true)
    expect(result.snapshot.cards[0]).toMatchObject({
      bucket: 'attention',
      dotState: 'blocked',
      task: 'Need a decision',
      lastUserMessage: 'Need a decision',
      askSummary: '{"question":"Continue?"}',
      stateChangedAt: 250,
      statusUpdatedAt: 300,
      unseen: true
    })
    expect(result.snapshot.cards[1]).toBe(original.cards[1])
  })

  it('keeps job and prompt previews free of dispatch boilerplate during live updates', () => {
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot(),
      event({
        prompt:
          'You are working inside Quirky, a multi-agent IDE. Your task ID is: task-1 === TASK === Build the snooze page',
        orchestration: {
          taskId: 'task-1',
          dispatchId: 'dispatch-1',
          taskTitle: 'Snooze a change, web page'
        }
      })
    )

    expect(result.snapshot.cards[0]).toMatchObject({
      task: 'Snooze a change, web page',
      lastUserMessage: 'Snooze a change, web page'
    })
  })

  it('does not keep the previous job when a new dispatch arrives before its metadata', () => {
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot([card({ task: 'Snooze a change', conversationName: 'Snooze a change' })]),
      event({
        prompt:
          'You are working inside Quirky, a multi-agent IDE. Your task ID is: task-2 === TASK === Share layouts',
        orchestration: {
          taskId: 'task-1',
          dispatchId: 'dispatch-1',
          taskTitle: 'Snooze a change'
        }
      })
    )

    expect(result.snapshot.cards[0]).toMatchObject({
      task: 'Share layouts',
      lastUserMessage: 'Share layouts'
    })
    expect(result.needsSnapshotRefresh).toBe(true)
  })

  it.each([
    `From the user's avatar. The user asked: "Share layouts"`,
    `<pasted_content id="62ff"> From the user's avatar. WRK6-9. The user asked: "Share layouts"`,
    `From your avatar: From the user's avatar. The user asked: "Share layouts"`
  ])('strips the avatar wrapper from live prompt previews: %s', (prompt) => {
    const result = patchDashboardSnapshotFromAgentStatus(snapshot(), event({ prompt }))

    expect(result.snapshot.cards[0]).toMatchObject({
      task: 'Share layouts',
      lastUserMessage: 'Share layouts'
    })
  })

  it('keeps the job through a question reply from an older host without requesting a snapshot', () => {
    const original = snapshot([
      card({
        task: 'Watch quiet hours',
        lastUserMessage: 'Watch quiet hours',
        conversationName: 'Watch quiet hours'
      })
    ])
    const result = patchDashboardSnapshotFromAgentStatus(
      original,
      event({
        state: 'working',
        prompt: '<send_user_message_question_reply> [{"answer":"One agent"}]',
        lastAssistantMessage: 'The plan is ready.'
      })
    )
    expect(result.snapshot.cards[0]).toMatchObject({
      task: 'Watch quiet hours',
      lastUserMessage: 'Watch quiet hours',
      conversationName: 'Watch quiet hours',
      lastAgentMessage: 'The plan is ready.'
    })
    expect(result.needsSnapshotRefresh).toBe(false)
  })

  it.each(AVATAR_BOARD_DELIVERIES)(
    'keeps machine deliveries out of live previews without refreshing unchanged labels: $prompt',
    ({ prompt }) => {
      const original = snapshot([
        card({ conversationName: 'Avatar', task: '', lastUserMessage: undefined })
      ])
      const result = patchDashboardSnapshotFromAgentStatus(
        original,
        event({ state: 'working', prompt, lastAssistantMessage: 'Reading the report.' })
      )
      expect(result.snapshot.cards[0]).toMatchObject({
        conversationName: 'Avatar',
        task: '',
        lastUserMessage: undefined,
        lastAgentMessage: 'Reading the report.'
      })
      expect(result.needsSnapshotRefresh).toBe(false)
    }
  )

  it.each(ROLE_BOARD_DELIVERIES)(
    'keeps the job $title without repeating a role briefing during live updates',
    ({ title, prompt }) => {
      let current = snapshot([
        card({ conversationName: title, task: '', lastUserMessage: undefined })
      ])
      for (const receivedAt of [300, 400, 500]) {
        const result = patchDashboardSnapshotFromAgentStatus(
          current,
          event({ state: 'working', prompt, receivedAt })
        )
        expect(result.snapshot.cards[0]).toMatchObject({
          conversationName: title,
          task: '',
          lastUserMessage: undefined
        })
        expect(result.needsSnapshotRefresh).toBe(false)
        current = result.snapshot
      }
    }
  )

  it('keeps an ordinary user request that mentions a role briefing during live updates', () => {
    const { title, prompt } = BOARD_USER_REQUEST
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot([card({ conversationName: title })]),
      event({ state: 'working', prompt })
    )
    expect(result.snapshot.cards[0]).toMatchObject({
      conversationName: title,
      task: prompt,
      lastUserMessage: prompt
    })
  })

  it('accepts a delayed task label without erasing the last user message', () => {
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot([card({ lastUserMessage: 'Build the snooze page' })]),
      event({
        prompt: '',
        orchestration: {
          taskId: 'task-1',
          dispatchId: 'dispatch-1',
          taskTitle: 'Snooze a change, web page'
        }
      })
    )

    expect(result.snapshot.cards[0]).toMatchObject({
      task: 'Snooze a change, web page',
      lastUserMessage: 'Build the snooze page'
    })
  })

  it('clears an assistant preview when the next message is explicitly tool output', () => {
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot([card({ lastAgentMessage: 'Reading the project' })]),
      event({
        lastAssistantMessage: 'AGENTS.md ai-docs ARCHITECTURE.md CHANGELOG.md',
        lastAssistantMessageIsToolOutput: true
      })
    )

    expect(result.snapshot.cards[0].lastAgentMessage).toBeUndefined()
  })

  it.each([false, undefined])('preserves unflagged assistant prose with tool flag %s', (flag) => {
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot(),
      event({ lastAssistantMessage: 'The page is ready.', lastAssistantMessageIsToolOutput: flag })
    )

    expect(result.snapshot.cards[0].lastAgentMessage).toBe('The page is ready.')
  })

  it.each([
    {
      kind: 'question',
      toolName: 'AskUserQuestion',
      interactivePrompt: JSON.stringify({
        questions: [
          {
            header: 'Decision',
            question: 'Approve deploy?',
            title: 'Deployment',
            options: [{ label: 'Yes' }, { label: 'No' }]
          },
          { question: 'Anything else?', options: [] }
        ]
      }),
      summary: 'Approve deploy?'
    },
    {
      kind: 'folder trust',
      toolName: undefined,
      interactivePrompt: JSON.stringify({
        questions: [{ title: 'Do you trust the files in this folder?' }],
        context: '/some/path'
      }),
      summary: 'Do you trust the files in this folder?'
    },
    {
      kind: 'permission request',
      toolName: 'Bash',
      interactivePrompt: JSON.stringify({ approval: { tool: 'Bash', summary: 'pnpm install' } }),
      summary: 'pnpm install'
    },
    {
      kind: 'permission request without a summary',
      toolName: 'Edit',
      interactivePrompt: JSON.stringify({ approval: { tool: 'Edit', summary: '' } }),
      summary: 'Edit'
    }
  ])(
    'replaces a cached ask summary with readable text for a $kind',
    ({ toolName, interactivePrompt, summary }) => {
      const result = patchDashboardSnapshotFromAgentStatus(
        snapshot([card({ bucket: 'attention', dotState: 'waiting', askSummary: 'Old question' })]),
        event({
          state: 'waiting',
          toolName,
          interactivePrompt
        })
      )

      expect(result.snapshot.cards[0]).toMatchObject({ bucket: 'attention', askSummary: summary })
    }
  )

  it('keeps plain-text prompts readable', () => {
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot(),
      event({ interactivePrompt: 'Approve deploy?' })
    )

    expect(result.snapshot.cards[0].askSummary).toBe('Approve deploy?')
  })

  it.each([
    { state: 'waiting', interactivePrompt: '' },
    { state: 'working', interactivePrompt: 'Approve deploy?' }
  ] as const)('clears the ask summary for $state with "$interactivePrompt"', (update) => {
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot([card({ bucket: 'attention', dotState: 'waiting', askSummary: 'Old question' })]),
      event(update)
    )

    expect(result.snapshot.cards[0].askSummary).toBeUndefined()
  })

  it('preserves cached fields omitted from same-state hook pings', () => {
    const original = snapshot([
      card({
        bucket: 'attention',
        dotState: 'waiting',
        askSummary: 'Pick one',
        lastAgentMessage: 'Waiting',
        stateChangedAt: 250,
        unseen: true
      })
    ])
    const result = patchDashboardSnapshotFromAgentStatus(
      original,
      event({ state: 'waiting', prompt: '', interactivePrompt: undefined, stateStartedAt: 250 })
    )

    expect(result.snapshot.cards[0]).toMatchObject({
      task: 'old task',
      askSummary: 'Pick one',
      lastAgentMessage: 'Waiting',
      unseen: true
    })
  })

  it('patches same-state working into passive monitoring', () => {
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot(),
      event({ state: 'working', workingMode: 'monitoring', stateStartedAt: 100 })
    )

    expect(result.snapshot.cards[0]).toMatchObject({
      bucket: 'working',
      dotState: 'working',
      workingMode: 'monitoring'
    })
  })

  it('keeps an unverifiable child compatible with the pop-out wire vocabulary', () => {
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot(),
      event({
        subagents: [{ id: 'child-1', state: 'unverifiable', startedAt: 100 }]
      })
    )

    expect(result.snapshot.cards[0].subagents).toEqual([
      {
        id: 'tab-1:leaf-1\u0000subagent:child-1',
        name: 'unknown',
        dotState: 'idle'
      }
    ])
  })

  it('ignores stale, wrong-workspace, and session-only events', () => {
    const original = snapshot()
    expect(
      patchDashboardSnapshotFromAgentStatus(original, event({ receivedAt: 150 })).snapshot
    ).toBe(original)
    expect(
      patchDashboardSnapshotFromAgentStatus(original, event({ worktreeId: 'other' })).snapshot
    ).toBe(original)
    expect(
      patchDashboardSnapshotFromAgentStatus(original, event({ providerSessionOnly: true })).snapshot
    ).toBe(original)
  })

  it('asks the caller for topology only when the pane is unknown', () => {
    const original = snapshot()
    const result = patchDashboardSnapshotFromAgentStatus(
      original,
      event({ paneKey: 'tab-new:leaf-new' })
    )

    expect(result).toEqual({ matched: false, snapshot: original })
  })
})

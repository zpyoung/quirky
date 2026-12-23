import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry, AgentStatusIpcPayload } from '../../shared/agent-status-types'
import { buildRuntimeMobileAgentStatus } from './runtime-mobile-agent-status-builder'
import { selectFreshAgentRowForMobileTab } from './runtime-hook-agent-row-selection'
import { presentTerminalProseQuestion } from '../../shared/agent-prose-question'
import { renewRuntimeMobileAgentStatusFromPtyTitle } from './runtime-mobile-agent-status-projection'
import { makeTuiIdlePty } from './tui-idle-wait-test-harness'

const QUESTION = '{"questions":[{"title":"Which database should the probe use?"}]}'

function waitingOnAsyncQuestion(hookAt: number): AgentStatusEntry {
  return {
    state: 'waiting',
    prompt: 'Set up a db',
    updatedAt: hookAt,
    stateStartedAt: hookAt,
    agentType: 'codex',
    toolName: 'request_user_input_async',
    interactivePrompt: QUESTION,
    mainAgent: { state: 'waiting', stateStartedAt: hookAt },
    paneKey: 'tab-1:leaf-1',
    stateHistory: []
  }
}

describe('paired/mobile Codex final prose questions', () => {
  const hookAt = 1_700_000_000_000
  const waiting: AgentStatusEntry = {
    ...presentTerminalProseQuestion(
      {
        state: 'done',
        prompt: 'Implement the button',
        agentType: 'codex',
        lastAssistantMessage: 'Can I proceed with two PRs?'
      },
      hookAt
    ),
    updatedAt: hookAt,
    stateStartedAt: hookAt,
    paneKey: 'tab-1:leaf-1',
    stateHistory: []
  }

  it('keeps the final question through idle title repaints without inventing answer controls', () => {
    const out = renewRuntimeMobileAgentStatusFromPtyTitle(
      waiting,
      makeTuiIdlePty({
        lastOscTitleEpochMs: hookAt + 3_600_000,
        lastAgentStatus: 'idle',
        lastAgentStatusStartedAtEpochMs: hookAt + 1_000,
        lastAgentStatusRichInvalidatedAtEpochMs: hookAt + 1_000
      })
    )
    expect(out).toEqual(waiting)
    expect(out?.interactivePrompt).toBeUndefined()
  })

  it.each([false, true])(
    'publishes an hour-old question to a phone, retained row: %s',
    (retained) => {
      const askedAt = Date.now() - 3_600_000
      const row: AgentStatusIpcPayload = {
        ...waiting,
        receivedAt: askedAt,
        stateStartedAt: askedAt,
        connectionId: null
      }
      const selected = selectFreshAgentRowForMobileTab({
        paneKey: row.paneKey,
        terminalHandle: null,
        hookRows: [row]
      })
      expect(selected).not.toBeNull()
      const result = buildRuntimeMobileAgentStatus(
        makeTuiIdlePty({
          title: null,
          titleUpdatedAt: null,
          lastOscTitle: 'Codex idle',
          lastOscTitleAt: 2,
          lastOscTitleEpochMs: askedAt + 1_000,
          lastAgentStatus: 'idle',
          lastAgentStatusStartedAtEpochMs: askedAt + 1_000,
          lastAgentStatusRichInvalidatedAtEpochMs: askedAt + 1_000
        }),
        {
          type: 'terminal',
          id: 'tab-1::leaf-1',
          parentTabId: 'tab-1',
          leafId: 'leaf-1',
          title: 'Terminal',
          isActive: true
        },
        null,
        retained ? selected : null,
        () => (retained ? [] : [row]),
        {
          getPaneKey: () => row.paneKey,
          getLeaf: () => null,
          getTrackedTitle: () => null
        }
      )
      expect(result.agentStatus).toMatchObject({
        state: 'waiting',
        lastAssistantMessage: 'Can I proceed with two PRs?'
      })
    }
  )

  it('does not interpret a working-to-idle title cycle as an answer', () => {
    const pty = makeTuiIdlePty({
      lastOscTitle: '⠋ repo',
      lastOscTitleEpochMs: hookAt + 60_000,
      lastAgentStatus: 'working',
      lastAgentStatusStartedAtEpochMs: hookAt + 50_000,
      lastAgentStatusRichInvalidatedAtEpochMs: hookAt + 50_000
    })
    expect(renewRuntimeMobileAgentStatusFromPtyTitle(waiting, pty)).toEqual(waiting)
    pty.lastAgentStatus = 'idle'
    pty.lastOscTitle = 'Codex idle'
    pty.lastOscTitleEpochMs = hookAt + 70_000
    pty.lastAgentStatusStartedAtEpochMs = hookAt + 70_000
    pty.lastAgentStatusRichInvalidatedAtEpochMs = hookAt + 70_000
    expect(renewRuntimeMobileAgentStatusFromPtyTitle(waiting, pty)).toEqual(waiting)
  })

  it('does not carry a final question into a replacement process', () => {
    const out = renewRuntimeMobileAgentStatusFromPtyTitle(
      waiting,
      makeTuiIdlePty({
        lastOscTitle: 'Codex idle',
        lastOscTitleEpochMs: hookAt + 60_000,
        lastAgentStatus: 'idle',
        lastAgentStatusStartedAtEpochMs: hookAt + 50_000,
        lastAgentStatusRichInvalidatedAtEpochMs: hookAt + 50_000,
        providerGenerationResetAtEpochMs: hookAt + 50_000
      })
    )
    expect(out?.state).toBe('done')
    expect(out?.lastAssistantMessage).toBeUndefined()
  })
})

describe('paired/mobile Codex status while an async question waits', () => {
  it('keeps the question when Codex repaints its working title after the hook', () => {
    const hookAt = 1_700_000_000_000
    const out = renewRuntimeMobileAgentStatusFromPtyTitle(
      waitingOnAsyncQuestion(hookAt),
      makeTuiIdlePty({
        lastOscTitle: '⠋ repo',
        lastOscTitleEpochMs: hookAt + 2_000,
        lastAgentStatus: 'working',
        lastAgentStatusStartedAtEpochMs: hookAt - 10_000,
        lastAgentStatusRichInvalidatedAtEpochMs: hookAt - 10_000
      })
    )
    expect(out).toMatchObject({ state: 'waiting', interactivePrompt: QUESTION })
  })

  it('lets the question go once the title leaves working and starts a new working stretch', () => {
    const hookAt = 1_700_000_000_000
    const out = renewRuntimeMobileAgentStatusFromPtyTitle(
      waitingOnAsyncQuestion(hookAt),
      makeTuiIdlePty({
        lastOscTitle: '⠋ repo',
        lastOscTitleEpochMs: hookAt + 60_000,
        lastAgentStatus: 'working',
        lastAgentStatusStartedAtEpochMs: hookAt + 50_000,
        lastAgentStatusRichInvalidatedAtEpochMs: hookAt + 50_000
      })
    )
    expect(out).not.toMatchObject({ state: 'waiting', interactivePrompt: QUESTION })
  })
})

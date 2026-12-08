import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../shared/agent-status-types'
import {
  demoteRuntimeMobileAgentStatus,
  renewRuntimeMobileAgentStatusFromPtyTitle
} from './runtime-mobile-agent-status-projection'
import type { RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'

const MESSAGE = 'Redrew the pipeline left to right'

function status(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'working',
    prompt: 'stale task',
    updatedAt: 1_700_000_000_000,
    stateStartedAt: 1_699_999_999_000,
    agentType: 'claude',
    paneKey: 'tab:leaf',
    terminalTitle: 'claude working',
    lastAssistantMessage: MESSAGE,
    interrupted: false,
    stateHistory: [],
    ...overrides
  }
}

function pty(lastAgentStatus: 'idle' | 'working' | 'permission'): RuntimePtyWorktreeRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only the title clock and agent-status fields set here.
  return {
    lastOscTitle: 'Claude Code',
    lastOscTitleEpochMs: 1_700_000_000_500,
    lastAgentStatus,
    lastAgentStatusStartedAtEpochMs: 1_700_000_000_500,
    lastAgentStatusRichInvalidatedAtEpochMs: 1_700_000_000_400
  } as RuntimePtyWorktreeRecord
}

describe('mobile completion status projection', () => {
  it.each([false, true])(
    'keeps the completion reply and interrupted verdict (%s) under an idle title',
    (interrupted) => {
      expect(
        renewRuntimeMobileAgentStatusFromPtyTitle(
          status({ state: 'done', interrupted }),
          pty('idle')
        )
      ).toMatchObject({ state: 'done', lastAssistantMessage: MESSAGE, interrupted })
    }
  )

  it.each(['working', 'permission'] as const)(
    'does not carry a finished reply into a new %s title',
    (titleState) => {
      const renewed = renewRuntimeMobileAgentStatusFromPtyTitle(
        status({ state: 'done', interrupted: true }),
        pty(titleState)
      )
      expect(renewed?.interrupted).toBeUndefined()
      expect(renewed?.lastAssistantMessage).toBeUndefined()
    }
  )

  it('keeps only a completed turn reply when demoting a stale working status', () => {
    expect(demoteRuntimeMobileAgentStatus(status({ state: 'done' }), pty('idle'))).toMatchObject({
      state: 'done',
      lastAssistantMessage: MESSAGE
    })
    expect(
      demoteRuntimeMobileAgentStatus(status({ state: 'working' }), pty('idle')).lastAssistantMessage
    ).toBeUndefined()
  })
})

import { describe, expect, it } from 'vitest'
import {
  AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
  AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE,
  restartContinuationMessage
} from './agent-session-restart-continuation'
import type { AgentSessionRestartActivity } from './agent-session-restart-activity'

describe('the restart continuation message', () => {
  it('keeps the original wording for a marker from a build that recorded only a working lead', () => {
    expect(restartContinuationMessage({})).toBe(AGENT_SESSION_RESTART_CONTINUATION_MESSAGE)
  })

  // The fingerprint covers the body, so it may depend on nothing the journal can restate.
  it('covers every kind of stopped work for a marker that carries a snapshot', () => {
    expect(
      restartContinuationMessage({ activity: { state: 'working', prompts: [], tasks: [] } })
    ).toBe(AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE)
  })

  it('tells Claude a restart-cut question was not declined, and only then', () => {
    const activity: AgentSessionRestartActivity = { state: 'blocked', prompts: [], tasks: [] }
    const plain = restartContinuationMessage({ activity })
    const guided = restartContinuationMessage({
      activity: { ...activity, claudeQuestionInterrupted: true }
    })

    expect(plain).toBe(AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE)
    expect(guided.startsWith(AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE)).toBe(true)
    expect(guided).toContain('came from that shutdown, not from the user')
  })
})

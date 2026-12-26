import { afterEach, expect, it } from 'vitest'
import { AGENT_DID_NOT_STOP } from '../../shared/fork-loops/loop-agent-change-detail'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import { createLoopWorkspaceWriters } from './loop-workspace-writers'

afterEach(closeHarnessDatabases)

it('counts an old agent that could not be stopped as a writer until a person answers', () => {
  const h = createHarness({
    loop: { state: 'paused', pauseReason: 'ask-before-next', pauseDetail: AGENT_DID_NOT_STOP }
  })
  const writers = createLoopWorkspaceWriters({
    store: h.store,
    agentStatus: () => [],
    hasWorkingTerminalAgent: async () => false,
    workspaceRoot: () => null
  })
  expect(writers.workingNow(h.row())).toEqual([expect.stringContaining('could not be stopped')])

  h.store.updateLoop('loop-1', { pauseReason: 'cap-time', pauseDetail: 'turn-did-not-stop' })
  expect(writers.workingNow(h.row())).toEqual([
    'the agent of this loop, whose last turn did not end; resume or stop the loop first'
  ])
  h.store.updateLoop('loop-1', {
    pauseReason: 'ask-before-next',
    pauseDetail: 'no-eligible-agent'
  })
  expect(writers.workingNow(h.row())).toEqual([])
  h.store.updateLoop('loop-1', { state: 'stopped', pauseDetail: AGENT_DID_NOT_STOP })
  expect(writers.workingNow(h.row())).toEqual([])
})

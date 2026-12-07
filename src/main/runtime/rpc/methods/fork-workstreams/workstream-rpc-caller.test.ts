import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks
} from '../../../orchestration/workstream-worker-hooks'
import {
  createSessionCallerHarness,
  SESSION_X,
  SESSION_Y,
  type SessionCallerHarness
} from '../../orchestration-session-caller-test-fixture'
import { resolveWorkstreamCaller } from './workstream-rpc-caller'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getStructuredAgentSessionHost: () => hostRef.current
  })
)

const originalHooks = getWorkstreamWorkerHooks()
let harness: SessionCallerHarness

function contextClaiming(sessionId: string) {
  return {
    runtime: harness.runtime,
    orchestrationCaller: undefined,
    orchestrationCompatibilityEvidence: { agentSessionId: sessionId },
    pairedDeviceId: undefined
  }
}

describe('resolveWorkstreamCaller', () => {
  beforeEach(() => {
    harness = createSessionCallerHarness(hostRef)
    setWorkstreamWorkerHooks({
      ...originalHooks,
      workstreamForOrchestratorSession: (id) =>
        id === SESSION_X ? { workstreamId: 'ws-1', role: 'orchestrator' } : null
    })
  })

  afterEach(() => {
    setWorkstreamWorkerHooks(originalHooks)
    harness.close()
    vi.restoreAllMocks()
  })

  it('names a live orchestrator by its session, so it can report without an id', async () => {
    await expect(
      resolveWorkstreamCaller(contextClaiming(SESSION_X), 'workstream.report', {})
    ).resolves.toEqual({ agentSessionId: SESSION_X })
  })

  // these claims used to read as the user, so report and decision request refused the orchestrator
  it("refuses an orchestrator's claim that does not verify, with the reason", async () => {
    const record = harness.records.get(SESSION_X)
    if (!record) {
      throw new Error('fixture session missing')
    }
    harness.records.set(SESSION_X, {
      ...record,
      lease: { ...record.lease, claimStatus: 'released' }
    })

    await expect(
      resolveWorkstreamCaller(contextClaiming(SESSION_X), 'workstream.decisionRequest', {})
    ).rejects.toThrow(/is not running right now/)
  })

  it('still reads an unverifiable claim from a session with no workstream role as the user', async () => {
    harness.records.delete(SESSION_Y)

    await expect(
      resolveWorkstreamCaller(contextClaiming(SESSION_Y), 'workstream.todoAdd', {})
    ).resolves.toEqual({ agentSessionId: null })
  })
})

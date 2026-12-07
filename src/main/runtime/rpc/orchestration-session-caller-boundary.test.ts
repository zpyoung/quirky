import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { z } from 'zod'
import type { ApprovalGate } from '../approvals/approval-gate'
import type { RpcMethod, RpcRequest } from './core'
import {
  createSessionCallerHarness,
  orchestrationRequest,
  SESSION_X,
  SESSION_Y,
  type SessionCallerHarness
} from './orchestration-session-caller-test-fixture'
import {
  needsBoundaryCallerResolution,
  needsOrchestrationCallerResolution
} from './orchestration-session-caller'
import { admitRpcRequest } from './rpc-request-admission-prologue'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks
} from '../orchestration/workstream-worker-hooks'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../native-chat/agent-session-wire/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getStructuredAgentSessionHost: () => hostRef.current
  })
)

const WORKSTREAM_ID = 'ws-1'
const MEMBER = 'wt-member'
const OUTSIDE = 'wt-outside'
const originalHooks = getWorkstreamWorkerHooks()

let harness: SessionCallerHarness
let requireSpy: MockInstance<ApprovalGate['require']>

function installHooks(orchestrators: readonly string[]): void {
  setWorkstreamWorkerHooks({
    workstreamForRun: () => null,
    workstreamForOrchestratorSession: (id) =>
      orchestrators.includes(id) ? { workstreamId: WORKSTREAM_ID } : null,
    allocateBranch: () => Promise.resolve('branch'),
    registerOwnedMember: () => Promise.resolve(),
    isInsideWorkstream: (_id, target) => target.worktreeId === MEMBER,
    approvesWorkerStartWithoutAsking: () => false
  })
}

// the boundary reads the parsed params, which a schema-less method never produces
function method(name: string): RpcMethod {
  return {
    name,
    permission: 'workspace',
    params: z.record(z.string(), z.unknown()),
    handler: vi.fn(async () => ({}))
  }
}

function rawRequest(
  name: string,
  params: Record<string, unknown>,
  evidence: RpcRequest['orchestrationCompatibilityEvidence']
): RpcRequest {
  return {
    id: 'rpc-1',
    authToken: 'test',
    method: name,
    params,
    ...(evidence ? { orchestrationCompatibilityEvidence: evidence } : {})
  }
}

function workerStart(placement: Record<string, unknown>, sessionId: string = SESSION_X) {
  return orchestrationRequest(
    'orchestration.workerStart',
    { spec: 's', ...placement },
    { sessionId }
  )
}

async function admit(request: RpcRequest, route?: { pairedDeviceId?: string }) {
  const target = method(request.method)
  const admission = await admitRpcRequest(
    {
      runtime: harness.runtime,
      registry: new Map([[target.name, target]]),
      meta: { runtimeId: 'rt' }
    },
    request,
    route,
    (candidate): candidate is RpcMethod => candidate === target
  )
  return { admission, target }
}

describe('workstream boundary caller resolution', () => {
  beforeEach(() => {
    harness = createSessionCallerHarness(hostRef)
    installHooks([SESSION_X])
    vi.spyOn(harness.runtime, 'getTerminalWorktreeIdForHandle').mockImplementation((handle) =>
      handle === 'term_member' ? MEMBER : OUTSIDE
    )
    vi.spyOn(harness.runtime, 'showTerminalWorkspaceLaunchScope').mockRejectedValue(
      new Error('not resolvable in this test')
    )
    vi.spyOn(harness.runtime, 'statRuntimeFile').mockRejectedValue(new Error('no workspace'))
    requireSpy = vi.spyOn(harness.runtime.approvalGate, 'require').mockResolvedValue('approved')
  })

  afterEach(() => {
    setWorkstreamWorkerHooks(originalHooks)
    harness.close()
    vi.restoreAllMocks()
  })

  describe('an orchestrator session calling a method outside the orchestration set', () => {
    it.each([
      ['files.write', { worktree: `id:${OUTSIDE}`, relativePath: 'a', content: 'b' }],
      ['terminal.send', { terminal: 'term_outside', text: 'ls' }]
    ])('is forced to approval for %s on a non-member', async (name, params) => {
      const { admission, target } = await admit(
        rawRequest(name, params, { agentSessionId: SESSION_X })
      )

      expect(admission).toMatchObject({ method: { name } })
      expect(requireSpy).toHaveBeenCalledTimes(1)
      expect(requireSpy.mock.calls[0][4]).toMatchObject({
        reason: expect.stringContaining(WORKSTREAM_ID)
      })
      expect(target.handler).not.toHaveBeenCalled()
    })

    it.each([
      ['files.write', { worktree: `id:${MEMBER}`, relativePath: 'a', content: 'b' }],
      ['terminal.send', { terminal: 'term_member', text: 'ls' }]
    ])('is not asked for %s on a member', async (name, params) => {
      const { admission } = await admit(rawRequest(name, params, { agentSessionId: SESSION_X }))

      expect(admission).toMatchObject({ method: { name } })
      expect(requireSpy).not.toHaveBeenCalled()
    })

    it('does not hand the method itself the boundary caller', async () => {
      const { admission } = await admit(
        rawRequest('files.write', { worktree: `id:${MEMBER}` }, { agentSessionId: SESSION_X })
      )

      expect(admission).toMatchObject({ caller: undefined })
    })

    it('leaves the request exactly as sent', async () => {
      const request = rawRequest(
        'files.write',
        { worktree: `id:${MEMBER}` },
        { agentSessionId: SESSION_X }
      )

      const { admission } = await admit(request)

      expect(admission).toMatchObject({ request })
    })

    it('does not resolve the session for a read', async () => {
      const { admission } = await admit(
        rawRequest('files.read', { worktree: `id:${OUTSIDE}` }, { agentSessionId: SESSION_X })
      )

      expect(admission).toMatchObject({ method: { name: 'files.read' } })
      expect(harness.runtime.ensureStructuredAgentSessionHost).not.toHaveBeenCalled()
      expect(requireSpy).not.toHaveBeenCalled()
    })
  })

  describe('orchestration.workerStart', () => {
    it('is forced to approval when it places a worker in an existing non-member worktree', async () => {
      const { admission } = await admit(workerStart({ worktree: `id:${OUTSIDE}` }))

      expect(admission).toMatchObject({ method: { name: 'orchestration.workerStart' } })
      expect(requireSpy).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['an existing member worktree', { worktree: `id:${MEMBER}` }],
      ['a new top-level worktree', { worktree: 'new-top-level' }],
      ['a new child worktree', { worktree: 'new-child' }],
      ['the current worktree', {}]
    ])('is not asked for %s', async (_label, placement) => {
      const { admission } = await admit(workerStart(placement))

      expect(admission).toMatchObject({ method: { name: 'orchestration.workerStart' } })
      expect(requireSpy).not.toHaveBeenCalled()
    })

    it('still hands the orchestration method its verified caller', async () => {
      const { admission } = await admit(workerStart({ worktree: `id:${MEMBER}` }))

      expect(admission).toMatchObject({ caller: { sessionId: SESSION_X } })
    })
  })

  describe('sessions that orchestrate no workstream', () => {
    it('is never resolved or asked', async () => {
      const request = rawRequest(
        'files.write',
        { worktree: `id:${OUTSIDE}` },
        { agentSessionId: SESSION_Y }
      )

      const { admission } = await admit(request)

      expect(needsBoundaryCallerResolution(request)).toBe(false)
      expect(admission).toMatchObject({ method: { name: 'files.write' } })
      expect(harness.runtime.ensureStructuredAgentSessionHost).not.toHaveBeenCalled()
      expect(requireSpy).not.toHaveBeenCalled()
    })

    it('costs nothing while no workstream hooks are installed', async () => {
      setWorkstreamWorkerHooks(originalHooks)
      const request = rawRequest(
        'files.write',
        { worktree: `id:${OUTSIDE}` },
        { agentSessionId: SESSION_X }
      )

      expect(needsBoundaryCallerResolution(request)).toBe(false)
      await admit(request)

      expect(harness.runtime.ensureStructuredAgentSessionHost).not.toHaveBeenCalled()
    })

    it('leaves a request with no session id synchronous', () => {
      const request = rawRequest(
        'terminal.send',
        { terminal: 'term_outside', text: 'ls' },
        undefined
      )
      const target = method('terminal.send')

      const admission = admitRpcRequest(
        {
          runtime: harness.runtime,
          registry: new Map([[target.name, target]]),
          meta: { runtimeId: 'rt' }
        },
        request,
        undefined,
        (candidate): candidate is RpcMethod => candidate === target
      )

      expect(admission).not.toBeInstanceOf(Promise)
    })
  })

  describe("a workstream orchestrator's claim that cannot be verified on a non-orchestration method", () => {
    const params = { worktree: `id:${OUTSIDE}`, relativePath: 'a', content: 'b' }

    // the boundary used to drop such a claim and let the mutation run unbounded
    async function expectRefused(
      request: RpcRequest,
      reason: RegExp,
      route?: { pairedDeviceId?: string }
    ): Promise<void> {
      const { admission, target } = await admit(request, route)

      expect(admission).toHaveProperty('rejected')
      expect(JSON.stringify(admission)).toMatch(reason)
      expect(requireSpy).not.toHaveBeenCalled()
      expect(target.handler).not.toHaveBeenCalled()
    }

    it('is refused when the session record does not exist', async () => {
      harness.records.delete(SESSION_X)

      await expectRefused(
        rawRequest('files.write', params, { agentSessionId: SESSION_X }),
        /No Quirky agent session/
      )
    })

    it('is refused when the session lease is not live', async () => {
      const record = harness.records.get(SESSION_X)
      if (!record) {
        throw new Error('fixture session missing')
      }
      harness.records.set(SESSION_X, {
        ...record,
        lease: { ...record.lease, claimStatus: 'released' }
      })

      await expectRefused(
        rawRequest('files.write', params, { agentSessionId: SESSION_X }),
        /is not running right now/
      )
    })

    it('is refused when the agent-session host is not running', async () => {
      hostRef.current = null

      await expectRefused(
        rawRequest('files.write', params, { agentSessionId: SESSION_X }),
        /cannot be verified/
      )
    })

    it('is refused when it reaches Quirky from a paired client', async () => {
      await expectRefused(
        rawRequest('files.write', params, { agentSessionId: SESSION_X }),
        /paired client/,
        { pairedDeviceId: 'device-1' }
      )
    })
  })

  describe('the methods that already resolved a session caller', () => {
    it('still refuse an unverifiable claim', async () => {
      harness.records.delete(SESSION_X)

      const { admission } = await admit(workerStart({ worktree: `id:${OUTSIDE}` }))

      expect(admission).toHaveProperty('rejected')
      expect(requireSpy).not.toHaveBeenCalled()
    })

    it('are the only ones the original resolution accepts', () => {
      expect(
        needsOrchestrationCallerResolution(
          rawRequest('files.write', {}, { agentSessionId: SESSION_X })
        )
      ).toBe(false)
      expect(needsOrchestrationCallerResolution(workerStart({}))).toBe(true)
    })
  })
})

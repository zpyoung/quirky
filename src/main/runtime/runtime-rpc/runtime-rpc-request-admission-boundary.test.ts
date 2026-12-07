import '../rpc/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { z } from 'zod'
import type { ApprovalGate } from '../approvals/approval-gate'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks
} from '../orchestration/workstream-worker-hooks'
import type { RpcMethod, RpcRequest } from '../rpc/core'
import {
  createSessionCallerHarness,
  SESSION_X,
  SESSION_Y,
  type SessionCallerHarness
} from '../rpc/orchestration-session-caller-test-fixture'
import { mayAwaitApproval } from '../rpc/public-contract-gate'
import { admitRpcRequest } from '../rpc/rpc-request-admission-prologue'
import { readRuntimeMetadata } from '../runtime-metadata'
import { QuirkyRuntimeRpcServer } from '../runtime-rpc'
import { openFramedSession, sendRequest, waitFor } from '../runtime-rpc-test-harness'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../native-chat/agent-session-wire/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getStructuredAgentSessionHost: () => hostRef.current
  })
)

const OUTSIDE = 'wt-outside'
const originalHooks = getWorkstreamWorkerHooks()

let harness: SessionCallerHarness
let requireSpy: MockInstance<ApprovalGate['require']>

function installHooks(orchestrators: readonly string[]): void {
  setWorkstreamWorkerHooks({
    workstreamForRun: () => null,
    workstreamForOrchestratorSession: (id) =>
      orchestrators.includes(id) ? { workstreamId: 'ws-1' } : null,
    allocateBranch: () => Promise.resolve('branch'),
    registerOwnedMember: () => Promise.resolve(),
    isInsideWorkstream: () => false,
    approvesWorkerStartWithoutAsking: () => false
  })
}

function fileWrite(extra: Partial<RpcRequest> = {}, sessionId: string = SESSION_X): RpcRequest {
  return {
    id: 'rpc-1',
    authToken: 'test',
    method: 'files.write',
    params: { worktree: `id:${OUTSIDE}`, relativePath: 'a', content: 'b' },
    orchestrationCompatibilityEvidence: { agentSessionId: sessionId },
    ...extra
  }
}

// the boundary reads the parsed params, which a schema-less method never produces
function stubMethod(name: string): RpcMethod {
  return {
    name,
    permission: 'workspace',
    params: z.record(z.string(), z.unknown()),
    handler: vi.fn(async () => ({}))
  }
}

/** An approval that stays open until its signal aborts, as a user who has not answered yet. */
function parkApprovalsUntilAborted(): { signals: (AbortSignal | undefined)[] } {
  const signals: (AbortSignal | undefined)[] = []
  requireSpy.mockImplementation(
    (_category, _caller, _summary, _effects, options) =>
      new Promise((_resolve, reject) => {
        signals.push(options?.signal)
        options?.signal?.addEventListener('abort', () => reject(new Error('client left')))
      })
  )
  return { signals }
}

describe('approval capacity for workstream boundary approvals', () => {
  beforeEach(() => {
    harness = createSessionCallerHarness(hostRef)
    installHooks([SESSION_X])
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

  describe('mayAwaitApproval', () => {
    it('is true for a mutation a workstream orchestrator makes without opting in', () => {
      expect(mayAwaitApproval(fileWrite())).toBe(true)
    })

    it.each([
      ['a read', fileWrite({ method: 'files.read' })],
      ['a session that orchestrates no workstream', fileWrite({}, SESSION_Y)],
      ['a request that claims no session', fileWrite({ orchestrationCompatibilityEvidence: {} })],
      [
        'an opted-in destructive call that has not confirmed and returns its preview',
        fileWrite({ method: 'worktree.rm', publicContract: 1 })
      ]
    ])('is false for %s', (_label, request) => {
      expect(mayAwaitApproval(request)).toBe(false)
    })

    it('is true once an opted-in destructive call confirms', () => {
      expect(
        mayAwaitApproval(fileWrite({ method: 'worktree.rm', publicContract: 1, confirm: true }))
      ).toBe(true)
    })

    it('is false for every request when no workstream hooks are installed', () => {
      setWorkstreamWorkerHooks(originalHooks)

      expect(mayAwaitApproval(fileWrite())).toBe(false)
    })
  })

  describe('the forced approval', () => {
    async function admit(request: RpcRequest, signal: AbortSignal) {
      const target = stubMethod(request.method)
      return admitRpcRequest(
        {
          runtime: harness.runtime,
          registry: new Map([[target.name, target]]),
          meta: { runtimeId: 'rt' }
        },
        request,
        { signal },
        (candidate): candidate is RpcMethod => candidate === target
      )
    }

    it('is cancelled by the disconnect signal', async () => {
      const { signals } = parkApprovalsUntilAborted()
      const controller = new AbortController()

      const admission = admit(fileWrite(), controller.signal)
      await vi.waitFor(() => expect(requireSpy).toHaveBeenCalledTimes(1))
      expect(signals[0]).toBe(controller.signal)
      controller.abort()

      await expect(admission).resolves.toHaveProperty('rejected')
    })
  })

  describe('on the local socket', () => {
    const servers: QuirkyRuntimeRpcServer[] = []

    afterEach(async () => {
      await Promise.all(servers.splice(0).map((server) => server.stop()))
    })

    async function startServer(longPollCap: number) {
      const userDataPath = mkdtempSync(join(tmpdir(), 'quirky-runtime-rpc-'))
      const server = new QuirkyRuntimeRpcServer({
        runtime: harness.runtime,
        userDataPath,
        keepaliveIntervalMs: 1000,
        longPollCap,
        methods: [stubMethod('files.write')]
      })
      servers.push(server)
      await server.start()
      const metadata = readRuntimeMetadata(userDataPath)
      return { server, endpoint: metadata!.transports[0]!.endpoint, authToken: metadata!.authToken }
    }

    it('admits a forced approval as a long-poll and ends it when the client disconnects', async () => {
      const { signals } = parkApprovalsUntilAborted()
      const { server, endpoint, authToken } = await startServer(1)
      const request = (id: string) => ({ ...fileWrite({ id, authToken: authToken ?? '' }) })

      const parked = openFramedSession(endpoint, request('req_parked'))
      await waitFor(() => server['activeLongPolls'] === 1)

      const overflow = await sendRequest(endpoint, request('req_overflow'))
      expect(overflow).toMatchObject({
        id: 'req_overflow',
        ok: false,
        error: { code: 'runtime_busy' }
      })

      parked.socket.destroy()
      await waitFor(() => server['activeLongPolls'] === 0)
      expect(signals[0]?.aborted).toBe(true)
    })
  })
})

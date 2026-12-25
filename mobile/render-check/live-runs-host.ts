import { z } from 'zod'
import { PLUGIN_LIVE_RESOURCES_CAPABILITY } from '../../src/shared/host-runtime-capabilities'
import type { RpcClient } from '../src/transport/rpc-client'
import type { RpcResponse } from '../src/transport/types'

const PROJECT = 'folder:render-check'
const subscribeParams = z.object({
  resource: z.object({ provider: z.string(), type: z.string(), key: z.string() })
})

const RECENT_RUNS = {
  'recent.0': {
    runId: 'nightly',
    pipelineName: 'Nightly checks',
    status: 'running',
    stageName: 'Review',
    pendingDecision: 'stage-approval',
    progress: { done: 2, total: 4 }
  },
  'recent.1': {
    runId: 'notes',
    pipelineName: 'Release notes',
    status: 'completed',
    progress: { done: 3, total: 3 }
  }
}

/** A run whose costs the computer keeps to itself. */
const NIGHTLY = {
  summary: {
    runId: 'nightly',
    delivery: 'running',
    status: 'running',
    currentStageId: 'review',
    progress: { done: 2, total: 4 },
    verification: { state: 'unverified', verified: 1, required: 2 },
    sources: [
      { id: 'run', state: 'current', revision: 41 },
      { id: 'cost', state: 'withheld', revision: null },
      { id: 'verification', state: 'current', revision: 3 }
    ]
  },
  'stage.0': {
    stageId: 'build',
    name: 'Build',
    verification: {
      check: 'tests-pass',
      checks: [{ state: 'verified', digest: '9f2c41d07ab3e865', at: '2026-01-02T03:04:05Z' }]
    }
  },
  'stage.1': { stageId: 'review', name: 'Review', attempt: 2, pendingDecision: 'stage-approval' }
}

/** One paired computer that answers what the page asks for, from fixed data that is not private. */
export function createLiveRunsRenderHost(kind: 'current' | 'older'): RpcClient {
  const answers: Record<string, unknown> = {
    'status.get': { capabilities: kind === 'current' ? [PLUGIN_LIVE_RESOURCES_CAPABILITY] : [] },
    'plugins.liveResources.acknowledge': { held: true },
    'plugins.liveResources.release': { released: true }
  }
  return {
    sendRequest: async (method: string): Promise<RpcResponse> =>
      method in answers
        ? { id: method, ok: true, result: answers[method] }
        : {
            id: method,
            ok: false,
            error: { code: 'not_found', message: `${method} is not part of this check` }
          },
    subscribe(_method, params, emit) {
      const { resource } = subscribeParams.parse(params)
      const now = Date.now()
      emit({
        type: 'ready',
        stream: '7b1a4c1e-7d2f-4d8e-9c55-0f6f4c1f7a10',
        projectKey: PROJECT,
        resumed: false,
        leaseMs: 45_000
      })
      emit({
        type: 'frame',
        sequence: 1,
        grant: 'render-check',
        sentAt: now,
        frame: {
          contract: 1,
          kind: 'snapshot',
          reset: null,
          address: {
            version: 1,
            hostId: 'local',
            projectKey: PROJECT,
            ...resource,
            keyspace: 1,
            schema: 1
          },
          cursor: { schema: 1, epoch: 'render-check', revision: 1 },
          expiresAt: now + 3_600_000,
          freshness: { observedAt: now, staleAt: null },
          coverage: { state: 'complete', missing: [] },
          health: { state: 'healthy', reason: null },
          records: Object.entries(resource.type === 'recent-runs' ? RECENT_RUNS : NIGHTLY).map(
            ([id, value]) => ({ id, value })
          )
        }
      })
      return () => {}
    },
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD
} from '../../src/shared/rpc-contract/structured-agent-session-candidate-checkpoint-params'
import type { RpcClient } from '../src/transport/rpc-client'
import type { RpcResponse } from '../src/transport/types'

const AT = Date.UTC(2026, 0, 2)

const LEGACY_OBJECTIVE = { revision: 'pi-objective-v1', label: null, seq: 0, at: null }
const NEW_OBJECTIVE = { revision: 'host-obj-1', label: null, seq: 1, at: AT + 10 }

const reference = (candidate: number, objectiveRevision = 'pi-objective-v1') => ({
  version: 1 as const,
  sessionId: 'chat-1',
  workspaceId: 'workspace-1',
  objectiveRevision,
  candidate,
  input: 'tree-1',
  epoch: 0
})

const candidate = (
  seq: number,
  roles: string[],
  verified: boolean,
  objectiveRevision?: string
) => ({
  reference: reference(seq, objectiveRevision),
  at: AT + seq,
  roles,
  restoredFrom: null,
  verification: verified
    ? { ref: 'check-plan:abc', status: 'passed', input: 'tree-1', at: AT }
    : null,
  recovery: { state: 'full', reasons: [] }
})

const EXPORT_COPY = {
  id: 'export-1',
  candidate: 2,
  path: '/tmp/quirky-pi-candidate-export-scene/workspace',
  at: AT,
  cleanedAt: null
}

function client(): RpcClient {
  let advanced = false
  let recordedNew = false
  let cleaned = false
  const answer = (method: string, params: Record<string, unknown> = {}): RpcResponse => {
    const ok = (result: unknown): RpcResponse => ({ id: method, ok: true, result })
    if (method === AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD) {
      return ok({
        current: advanced ? NEW_OBJECTIVE : LEGACY_OBJECTIVE,
        objectives: advanced ? [LEGACY_OBJECTIVE, NEW_OBJECTIVE] : [LEGACY_OBJECTIVE]
      })
    }
    if (method === AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD) {
      advanced = true
      return ok({ ok: true, objective: NEW_OBJECTIVE })
    }
    if (method === AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD) {
      if (params.objectiveRevision === 'host-obj-1') {
        return ok({
          candidates: recordedNew
            ? [candidate(1, ['baseline', 'current'], false, 'host-obj-1')]
            : [],
          restores: [],
          epoch: 0
        })
      }
      return ok({
        candidates: [candidate(1, ['baseline'], false), candidate(2, ['current', 'best'], true)],
        restores: [],
        epoch: 0
      })
    }
    if (method === AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD) {
      if (advanced) {
        recordedNew = true
        return ok({
          ok: true,
          candidate: candidate(1, ['baseline', 'current'], false, 'host-obj-1')
        })
      }
      return ok({ ok: true, candidate: candidate(3, ['current'], false) })
    }
    if (method === AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD) {
      return ok({
        ok: true,
        previewId: 'preview-1',
        reference: reference(2),
        files: [
          {
            path: 'a.txt',
            change: 'replace',
            owner: 'unknown',
            state: 'needs-consent',
            reason: null,
            beforeDigest: 'before-a',
            afterDigest: 'after-a'
          }
        ],
        diff: '-a start\n+a changed\n',
        diffTruncated: false,
        losses: ['a.txt'],
        outstanding: ['a.txt'],
        recovery: { state: 'full', reasons: [] }
      })
    }
    if (method === AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD) {
      return ok({ ok: true, files: [{ path: 'a.txt', state: 'restored' }] })
    }
    if (method === AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD) {
      return ok({ ok: true, export: EXPORT_COPY })
    }
    if (method === AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD) {
      if (params.objectiveRevision === 'host-obj-1') {
        return ok({ exports: [] })
      }
      return ok({ exports: [cleaned ? { ...EXPORT_COPY, cleanedAt: AT + 99 } : EXPORT_COPY] })
    }
    if (method === AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD) {
      cleaned = true
      return ok({ ok: true })
    }
    if (method === 'agentSession.history') {
      return ok({ ok: true, page: { fence: 3, items: [] } })
    }
    return {
      id: method,
      ok: false,
      error: { code: 'not_found', message: `${method} is not part of this check` }
    }
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every method here takes an object.
    sendRequest: async (method: string, params?: unknown) =>
      answer(method, (params ?? {}) as Record<string, unknown>),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

/** One chat whose host serves candidate checkpoints and disposable copies. */
export function createCandidateCheckpointsSource() {
  return {
    client: client(),
    sessionId: 'chat-1',
    candidateExports: true,
    candidateObjective: true
  }
}

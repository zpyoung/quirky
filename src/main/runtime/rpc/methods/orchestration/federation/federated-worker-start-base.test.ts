import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
} from '../../../../../../shared/protocol-version'
import { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationDb } from '../../../../orchestration/db'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks
} from '../../../../orchestration/workstream-worker-hooks'
import { startFederatedWorker } from './federated-worker-start'

describe('federated worker start approved base', () => {
  const previousHooks = getWorkstreamWorkerHooks()
  const databases: OrchestrationDb[] = []

  afterEach(() => {
    setWorkstreamWorkerHooks(previousHooks)
    for (const database of databases.splice(0)) {
      database.close()
    }
    vi.restoreAllMocks()
  })

  async function startOnRepo(repoSelector: string): Promise<{ attachedBase: unknown }> {
    const db = new OrchestrationDb(':memory:')
    databases.push(db)
    const runtime = new QuirkyRuntimeService()
    runtime.setOrchestrationDb(db)
    const run = db.createRun({
      objective: 'federated worker',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:leaf_coord'
    })
    const task = db.createTask({ spec: 'remote work', runId: run.id })
    setWorkstreamWorkerHooks({
      ...previousHooks,
      workstreamForRun: () => ({ workstreamId: 'ws_1', workerCap: 4 }),
      allocateBranch: async () => 'ws/branch',
      workerBaseFor: (_id, repoId) => (repoId === 'windows-repo' ? 'approved-base' : null)
    })
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockReturnValue({
      environmentId: 'environment_remote',
      name: 'remote',
      peerFingerprint: 'remote_peer',
      pairingRevision: 73
    })
    const remoteCall = vi
      .spyOn(runtime, 'callOrchestrationWorkerServer')
      .mockImplementation(async (_environmentId, method, params) => {
        if (method === 'status.get') {
          return {
            capabilities: [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
            ]
          }
        }
        if (method === 'repo.show') {
          return { repo: { id: 'windows-repo' } }
        }
        return { dispatchId: (params as { dispatchId: string }).dispatchId, state: 'starting' }
      })

    await startFederatedWorker({
      params: {
        task: task.id,
        from: 'term_coord',
        on: 'remote',
        worktree: 'new-top-level',
        repo: repoSelector,
        baseBranch: 'worker-requested-base',
        agent: 'codex'
      },
      runtime,
      db,
      runId: run.id,
      task,
      orchestrationMutation: {
        callerFingerprint: 'caller',
        requestId: 'remote_start',
        method: 'orchestration.workerStart',
        payloadHash: 'payload'
      }
    })

    const attach = remoteCall.mock.calls.find(
      (call) => call[1] === 'orchestration.federationAttachStart'
    )
    return { attachedBase: (attach?.[2] as { baseBranch?: unknown } | undefined)?.baseBranch }
  }

  it.each(['windows-repo', 'id:windows-repo'])(
    'creates from the approved base when the repo is selected as %s',
    async (selector) => {
      expect((await startOnRepo(selector)).attachedBase).toBe('approved-base')
    }
  )
})

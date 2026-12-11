import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_VERSION
} from '../../shared/protocol-version'
import type { RuntimeOrchestrationEnvelope } from '../../shared/runtime-rpc-envelope'
import {
  isOrchestrationMutation,
  orchestrationMigrationData
} from '../../shared/orchestration-rpc-contract'
import type { RuntimeStatus } from '../../shared/runtime-types'
import type {
  OrchestrationEnvironmentCallOptions,
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from './orchestration/environment-transport'
import { OrchestrationError } from './orchestration/orchestration-error'
import {
  clearFederationAckCheckpoints,
  releaseFederationAckCheckpoint
} from './orchestration/federation-ack-checkpoints'
import { syncFederatedDispatch } from '../fork-heimdall/orchestration/federation-sync'
import type { OrchestrationDb } from './orchestration/db'
import type { FederationRuntime } from './orchestration/federation-runtime'
import { FederationRelayScheduler } from './orchestration/federation-relay-scheduler'
import { FederationAcknowledgmentRecovery } from './orchestration/federation-acknowledgment-recovery'

export class RuntimeOrchestrationFederation {
  private readonly syncs = new Map<string, { db: OrchestrationDb; promise: Promise<void> }>()
  private readonly warnings = new Set<string>()
  private relayGeneration = 0
  private readonly relay = new FederationRelayScheduler((dispatchId, environmentId) =>
    this.runRelay(dispatchId, environmentId)
  )
  private readonly terminalRecovery = new FederationAcknowledgmentRecovery({
    findNextAfter: (cursor) =>
      this.runtime
        .getOrchestrationDb()
        .findNextTerminalFederatedDispatchPendingAcknowledgment(cursor),
    sync: (dispatchId) => this.runtime.syncOrchestrationFederatedDispatch(dispatchId),
    acknowledgedThrough: (dispatchId) =>
      this.runtime.getOrchestrationDb().getFederatedDispatch(dispatchId)
        ?.to_home_acknowledged_sequence ?? null
  })

  constructor(
    private readonly runtime: FederationRuntime,
    private readonly transport: OrchestrationEnvironmentTransport | null
  ) {}

  resolveWorkerServer(selector: string): OrchestrationWorkerServer {
    if (!this.transport) {
      throw new OrchestrationError(
        'server_required',
        'Connected-server orchestration is unavailable in this runtime.'
      )
    }
    return this.transport.resolve(selector)
  }

  async callWorkerServer(
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    envelope?: RuntimeOrchestrationEnvelope,
    internal?: OrchestrationEnvironmentCallOptions
  ): Promise<unknown> {
    if (!this.transport) {
      throw new OrchestrationError(
        'server_required',
        'Connected-server orchestration is unavailable in this runtime.'
      )
    }
    if (isOrchestrationMutation(method, params) && !internal?.contractVerified) {
      const statusResponse = await this.transport.call(
        selector,
        'status.get',
        undefined,
        timeoutMs,
        undefined,
        internal?.expectedEnvironmentPairingRevision
      )
      if (statusResponse.ok === false) {
        throw new OrchestrationError(
          statusResponse.error.code,
          statusResponse.error.message,
          statusResponse.error.data
        )
      }
      const status = statusResponse.result as RuntimeStatus
      if (!status.capabilities?.includes(ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY)) {
        throw new OrchestrationError(
          'orchestration_migration_required',
          'The connected worker server does not support the current orchestration contract. No effects were applied.',
          orchestrationMigrationData('runtime_capability_missing')
        )
      }
    }
    const response = await this.transport.call(
      selector,
      method,
      params,
      timeoutMs,
      method.startsWith('orchestration.')
        ? { ...envelope, orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION }
        : envelope,
      internal?.expectedEnvironmentPairingRevision
    )
    if (response.ok === false) {
      throw new OrchestrationError(response.error.code, response.error.message, response.error.data)
    }
    return response.result
  }

  async sync(runId?: string): Promise<void> {
    if (!this.transport) {
      return
    }
    const dispatches = this.runtime.getOrchestrationDb().listActiveFederatedDispatches(runId)
    await Promise.allSettled(dispatches.map((dispatch) => this.syncDispatch(dispatch.dispatch_id)))
  }

  syncDispatch(dispatchId: string): Promise<void> {
    const db = this.runtime.getOrchestrationDb()
    const current = this.syncs.get(dispatchId)
    if (current?.db === db) {
      return current.promise
    }
    const generation = this.relayGeneration
    const isCurrent = (): boolean =>
      generation === this.relayGeneration && this.runtime.getOrchestrationDb() === db
    const sync = syncFederatedDispatch(this.runtime, dispatchId, isCurrent)
      .then(() => {
        if (this.syncs.get(dispatchId)?.promise === sync) {
          this.warnings.delete(dispatchId)
          this.relay.noteSynced(dispatchId)
        }
      })
      .catch((error: unknown) => {
        if (this.syncs.get(dispatchId)?.promise === sync && !this.warnings.has(dispatchId)) {
          console.warn(`[orchestration] Federation sync failed for ${dispatchId}:`, error)
          this.warnings.add(dispatchId)
        }
        throw error
      })
      .finally(() => {
        if (this.syncs.get(dispatchId)?.promise !== sync) {
          return
        }
        this.syncs.delete(dispatchId)
        if (!db.isFederatedDispatchRelayEligible(dispatchId)) {
          releaseFederationAckCheckpoint(this.runtime, dispatchId)
        }
      })
    this.syncs.set(dispatchId, { db, promise: sync })
    return sync
  }

  async syncDispatchAfterCurrent(dispatchId: string): Promise<void> {
    const db = this.runtime.getOrchestrationDb()
    const current = this.syncs.get(dispatchId)
    if (current?.db === db) {
      await current.promise.catch(() => undefined)
    }
    await this.syncDispatch(dispatchId)
  }

  ensureRelay(runId?: string, rearm = false): void {
    if (!this.transport) {
      return
    }
    for (const dispatch of this.runtime.getOrchestrationDb().listActiveFederatedDispatches(runId)) {
      this.relay.ensure(dispatch.dispatch_id, dispatch.environment_id, rearm)
    }
    this.terminalRecovery.ensure()
  }

  environmentVerified(environmentId: string): void {
    this.relay.environmentVerified(environmentId)
  }

  private async runRelay(
    dispatchId: string,
    environmentId: string
  ): Promise<'synced' | 'failed' | 'ended'> {
    const db = this.runtime.getOrchestrationDb()
    const generation = this.relayGeneration
    if (!db.isFederatedDispatchRelayEligible(dispatchId)) {
      this.warnings.delete(dispatchId)
      return 'ended'
    }
    try {
      await this.syncDispatch(dispatchId)
      return 'synced'
    } catch {
      if (generation !== this.relayGeneration) {
        return 'ended'
      }
      if (this.transport?.hasEnvironment?.(environmentId) === false) {
        this.warnings.delete(dispatchId)
        return 'ended'
      }
      return 'failed'
    }
  }

  stopRelay(): void {
    this.relayGeneration += 1
    this.relay.reset()
    this.terminalRecovery.reset()
    this.warnings.clear()
    this.syncs.clear()
    clearFederationAckCheckpoints(this.runtime)
  }
}

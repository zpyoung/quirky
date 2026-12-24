import { defineMethod, defineStreamingMethod } from '../../core'
import {
  BlockedOperationAnswerRequestSchema,
  EmptyHeimdallRequestSchema,
  HEIMDALL_CHANNELS,
  HeimdallEnrollRequestSchema,
  HeimdallUnsubscribeRequestSchema,
  WatcherCommandRequestSchema,
  WatcherTargetSchema,
  type HeimdallFleetSnapshot,
  type WatcherDetail
} from '../../../../../shared/fork-heimdall/api'
import type { BlockedOperationOutcome } from '../../../../../shared/fork-heimdall/blocked-operation'
import { heimdallEnrollmentRefusalError } from '../../../../../shared/fork-heimdall/enrollment-refusal-error'
import { requireHeimdallKernel, requireHeimdallTransport } from './kernel-binding'
import { HEIMDALL_OBJECTIVE_METHODS } from '../fork-heimdall-objective/objective-detail-method'
import {
  LEGACY_HEIMDALL_METHODS,
  LegacyHeimdallEnrollRequestSchema,
  LegacyWatcherIdRequestSchema,
  projectLegacyDebugReport,
  projectLegacyEnrollResult
} from './legacy-wire'
import {
  projectBlockedOperationsForClient,
  projectHeimdallDetailForClient
} from './dispatch-result-wire'
import {
  projectHeimdallDetailParkReasonForClient,
  projectHeimdallFleetSnapshotForClient,
  projectWatcherListEntryForClient
} from './park-reason-wire'

let fleetSubscriptionSequence = 0

function assertLocalTarget(target: {
  connectionId: string | null
  pairingRevision: number | null
}): void {
  if (target.connectionId !== null || target.pairingRevision !== null) {
    throw new Error('A remote runtime can only serve locally owned Heimdall watchers')
  }
}

export const HEIMDALL_METHODS = [
  ...LEGACY_HEIMDALL_METHODS,
  ...HEIMDALL_OBJECTIVE_METHODS,
  defineMethod({
    name: HEIMDALL_CHANNELS.enroll,
    permission: 'workspace',
    params: HeimdallEnrollRequestSchema.or(LegacyHeimdallEnrollRequestSchema),
    handler: async (request, context) => {
      const { runtime, clientKind } = context
      if (!('input' in request)) {
        const legacy = await requireHeimdallKernel(runtime).enroll(request)
        if (legacy.status === 'refused') {
          throw heimdallEnrollmentRefusalError(legacy)
        }
        return projectLegacyEnrollResult({
          ...legacy,
          entry: projectWatcherListEntryForClient(legacy.entry, context)
        })
      }
      const { input, owner } = request
      if (clientKind === 'runtime' && owner !== null) {
        throw new Error('A remote runtime cannot route transitive Heimdall enrollment')
      }
      const result =
        clientKind === 'runtime'
          ? await requireHeimdallKernel(runtime).enroll(input)
          : await requireHeimdallTransport(runtime).enroll(input, owner ?? undefined)
      if (result.status === 'refused') {
        throw heimdallEnrollmentRefusalError(result)
      }
      return { ...result, entry: projectWatcherListEntryForClient(result.entry, context) }
    }
  }),
  defineMethod({
    name: HEIMDALL_CHANNELS.fleet,
    permission: 'workspace',
    params: EmptyHeimdallRequestSchema,
    handler: async (_params, context) => {
      const { runtime, clientKind } = context
      const snapshot =
        clientKind === 'runtime'
          ? await requireHeimdallKernel(runtime).fleet()
          : await requireHeimdallTransport(runtime).fleet()
      return projectHeimdallFleetSnapshotForClient(snapshot, context)
    }
  }),
  defineMethod({
    name: HEIMDALL_CHANNELS.detail,
    permission: 'workspace',
    params: WatcherTargetSchema,
    handler: async (target, context) => {
      const { runtime, clientKind } = context
      let detail: WatcherDetail
      if (clientKind === 'runtime') {
        assertLocalTarget(target)
        detail = await requireHeimdallKernel(runtime).detail(target)
      } else {
        detail = await requireHeimdallTransport(runtime).detail(target)
      }
      return projectHeimdallDetailForClient(
        projectHeimdallDetailParkReasonForClient(detail, context),
        context
      )
    }
  }),
  defineMethod({
    name: HEIMDALL_CHANNELS.command,
    permission: 'workspace',
    params: WatcherCommandRequestSchema,
    handler: (request, { runtime, clientKind }) => {
      if (clientKind === 'runtime') {
        assertLocalTarget(request.target)
        return requireHeimdallKernel(runtime).command(request)
      }
      return requireHeimdallTransport(runtime).command(request)
    }
  }),
  defineMethod({
    name: HEIMDALL_CHANNELS.blockedOperations,
    permission: 'workspace',
    params: WatcherTargetSchema,
    handler: async (target, context) => {
      const { runtime, clientKind } = context
      let operations
      if (clientKind === 'runtime') {
        assertLocalTarget(target)
        operations = await requireHeimdallKernel(runtime).blockedOperations(target.watcherId)
      } else {
        operations = await requireHeimdallTransport(runtime).blockedOperations(target)
      }
      return {
        operations: operations && projectBlockedOperationsForClient(operations, context)
      }
    }
  }),
  // no capability gate: the envelope is strictly narrower than `answer-escalation`
  defineMethod({
    name: HEIMDALL_CHANNELS.answerBlockedOperation,
    permission: 'workspace',
    params: BlockedOperationAnswerRequestSchema,
    handler: async (
      { target, command },
      { runtime, clientKind }
    ): Promise<BlockedOperationOutcome> => {
      if (command.scope.runId !== target.watcherId) {
        return {
          status: 'refused',
          reason: 'wrong-scope',
          detail: 'The command names a different watcher than its target'
        }
      }
      if (clientKind === 'runtime') {
        assertLocalTarget(target)
        return requireHeimdallKernel(runtime).answerBlockedOperation(command)
      }
      return requireHeimdallTransport(runtime).answerBlockedOperation(target, command)
    }
  }),
  defineMethod({
    name: HEIMDALL_CHANNELS.debugReport,
    permission: 'workspace',
    params: WatcherTargetSchema.or(LegacyWatcherIdRequestSchema),
    handler: async (target, { runtime, clientKind }) => {
      if (!('connectionId' in target)) {
        return projectLegacyDebugReport(
          await requireHeimdallKernel(runtime).debugReport(target.watcherId)
        )
      }
      if (clientKind === 'runtime') {
        assertLocalTarget(target)
        return await requireHeimdallKernel(runtime).debugReport(target.watcherId)
      }
      return await requireHeimdallTransport(runtime).debugReport(target)
    }
  }),
  defineStreamingMethod({
    name: HEIMDALL_CHANNELS.subscribe,
    permission: 'workspace',
    params: EmptyHeimdallRequestSchema,
    handler: async (_params, context, emit) => {
      const { runtime, clientKind, connectionId, signal } = context
      await new Promise<void>((resolve) => {
        let closed = false
        let emission = Promise.resolve()
        let unsubscribe = (): void => undefined
        const subscriptionId = `heimdall-${connectionId ?? 'inproc'}-${++fleetSubscriptionSequence}`
        const cleanup = (): void => {
          if (closed) {
            return
          }
          closed = true
          unsubscribe()
          signal?.removeEventListener('abort', cleanup)
          const finish = (): void => {
            emit({ type: 'end' })
            resolve()
          }
          void emission.then(finish, finish)
        }
        const emitSnapshot = (
          type: 'ready' | 'snapshot',
          supplied?: HeimdallFleetSnapshot
        ): void => {
          emission = emission
            .then(async () => {
              if (closed) {
                return
              }
              const snapshot = projectHeimdallFleetSnapshotForClient(
                supplied ??
                  (clientKind === 'runtime'
                    ? await requireHeimdallKernel(runtime).fleet()
                    : await requireHeimdallTransport(runtime).fleet()),
                context
              )
              if (!closed) {
                emit(type === 'ready' ? { type, subscriptionId, snapshot } : { type, snapshot })
              }
            })
            .catch(() => cleanup())
        }
        unsubscribe =
          clientKind === 'runtime'
            ? requireHeimdallKernel(runtime).subscribe(() => emitSnapshot('snapshot'))
            : requireHeimdallTransport(runtime).subscribe((snapshot) =>
                emitSnapshot('snapshot', snapshot)
              )
        runtime.registerSubscriptionCleanup(subscriptionId, cleanup, connectionId)
        signal?.addEventListener('abort', cleanup, { once: true })
        if (signal?.aborted) {
          cleanup()
          return
        }
        emitSnapshot('ready')
      })
    }
  }),
  defineMethod({
    name: HEIMDALL_CHANNELS.unsubscribe,
    permission: 'workspace',
    params: HeimdallUnsubscribeRequestSchema,
    handler: ({ subscriptionId }, { runtime }) => {
      runtime.cleanupSubscription(subscriptionId)
      return { unsubscribed: true }
    }
  })
]

// Makes the chats of this host producers of Observe, under the rules that any other producer meets.

import { TRAJECTORY_CAPABILITIES } from '../../packages/plugin-sdk/trajectory'
import type { TraceCollectionGate } from '../trajectory-capture/trace-collection-gate'
import type { TraceObservationService, TraceSessionCaller } from './trace-observation-service'
import { TraceObservationError } from './trace-observation-error'

export type ObservedChatSources = {
  /** Asked each time, because Observe can start after the chats do. */
  service: () => TraceObservationService | undefined
  record: (sessionId: string) => TraceSessionCaller['record'] | null
}

/** Null when the person's grant says no. Storage that can't be opened is still a failure. */
async function whileGranted<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof TraceObservationError && error.refusal !== 'storage_unavailable') {
      return null
    }
    throw error
  }
}

export function observedChatCollection(sources: ObservedChatSources): TraceCollectionGate {
  return async ({ session }) => {
    const service = sources.service()
    const record = service && sources.record(session)
    if (!service || !record) {
      return null
    }
    // Only the process that Quirky started for this chat can reach the socket its facts come over.
    const caller = { record, holdsProof: true }
    return whileGranted(async () => {
      const { collection, scope } = await service.openCollection(caller, TRAJECTORY_CAPABILITIES)
      return {
        scope,
        fingerprintKey: service.captureKey(collection),
        accept: (events) => whileGranted(() => service.ingest(caller, collection, events))
      }
    })
  }
}

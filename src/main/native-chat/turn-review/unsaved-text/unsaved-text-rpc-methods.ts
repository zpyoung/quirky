import {
  UnsavedTextAnswerParams,
  UnsavedTextOpenFilesParams,
  UnsavedTextSubscribeParams
} from '../../../../shared/rpc-contract/unsaved-text-params'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../../runtime/rpc/core'
import { unsavedTextExchangeOf, type UnsavedTextClient } from './unsaved-text-exchange'

let subscriptionSequence = 0

function clientOf(context: RpcContext, reporterId: string): UnsavedTextClient | null {
  const { connectionId, pairedDeviceId } = context
  return connectionId ? { connectionId, pairedDeviceId, reporterId } : null
}

export const UNSAVED_TEXT_METHODS = [
  defineStreamingMethod({
    name: 'unsavedText.subscribe',
    permission: 'workspace',
    params: UnsavedTextSubscribeParams,
    handler: async (params, context, emit) => {
      const { runtime, signal } = context
      const client = clientOf(context, params.reporterId)
      if (!client || signal?.aborted) {
        emit({ type: 'end' })
        return
      }
      await new Promise<void>((resolve) => {
        const disconnect = unsavedTextExchangeOf(runtime).connect(client, emit)
        subscriptionSequence += 1
        const subscriptionId = `unsaved-text-${client.connectionId}-${subscriptionSequence}`
        runtime.registerSubscriptionCleanup(
          subscriptionId,
          () => {
            disconnect()
            emit({ type: 'end' })
            resolve()
          },
          client.connectionId
        )
        signal?.addEventListener('abort', () => runtime.cleanupSubscription(subscriptionId), {
          once: true
        })
      })
    }
  }),
  defineMethod({
    name: 'unsavedText.openFiles',
    permission: 'workspace',
    params: UnsavedTextOpenFilesParams,
    handler: async (params, context) => {
      const client = clientOf(context, params.reporterId)
      return client
        ? unsavedTextExchangeOf(context.runtime).openFiles(
            client,
            params.requestId,
            params.paths,
            params.folders
          )
        : { accepted: false, files: [] }
    }
  }),
  defineMethod({
    name: 'unsavedText.answer',
    permission: 'workspace',
    params: UnsavedTextAnswerParams,
    handler: (params, context) => {
      const client = clientOf(context, params.reporterId)
      return client
        ? unsavedTextExchangeOf(context.runtime).answer(client, params.requestId, params)
        : { accepted: false }
    }
  })
]

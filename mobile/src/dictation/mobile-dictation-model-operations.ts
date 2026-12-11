import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { dictationSetupSchema, dictationUnreadReplySchema } from './dictation-reply-schema'

export const dictationSetupRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'speech.dictation-setup',
    method: 'speech.models.list',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('dictation-setup', dictationSetupSchema)
  })
)

// The sheet polls models.list for progress; it never reads the download reply body.
export const dictationModelDownload = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'speech.dictation-model-download',
    method: 'speech.models.download',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('dictation-download-started', dictationUnreadReplySchema)
  })
)

// Both writes replace the displayed setup without a refetch.
export const dictationModelDelete = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'speech.dictation-model-delete',
    method: 'speech.models.delete',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('dictation-setup', dictationSetupSchema)
  })
)

export const dictationConfigWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'speech.dictation-config',
    method: 'speech.dictation.setup',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('dictation-setup', dictationSetupSchema)
  })
)

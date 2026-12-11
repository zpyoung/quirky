import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

// Read the transcript after the staleness check, not as part of accepting a reply.
const dictationUnreadReplySchema = z.unknown()

export const dictationSessionStart = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'speech.dictation-start',
    method: 'speech.dictation.start',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('dictation-started', dictationUnreadReplySchema)
  })
)

export const dictationAudioChunkSend = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'speech.dictation-chunk',
    method: 'speech.dictation.chunk',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('dictation-chunk-received', dictationUnreadReplySchema)
  })
)

// Keep transcript reads after the caller’s staleness guard; moving them here would expose property-read failures from superseded dictation.
export const dictationSessionFinish = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'speech.dictation-finish',
    method: 'speech.dictation.finish',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('dictation-finished', dictationUnreadReplySchema)
  })
)

// Cancel callers already discarded local state and ignore cleanup failures; declare skip policy even though no caller interprets it.
export const dictationSessionCancel = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'speech.dictation-cancel-or-skip',
    method: 'speech.dictation.cancel',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('dictation-cancelled', dictationUnreadReplySchema)
  })
)

import * as z from 'zod'
import { rpcResultOrSkip, rpcResultOrThrowMessage } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

// Read the transcript after the staleness check, not as part of accepting a reply.
const dictationUnreadReplySchema = z.unknown()

export const dictationSessionStart = rpcResultOrThrowMessage({
  name: 'speech.dictation-start',
  method: 'speech.dictation.start',
  read: rpcResultVariant('dictation-started', dictationUnreadReplySchema)
})

export const dictationAudioChunkSend = rpcResultOrThrowMessage({
  name: 'speech.dictation-chunk',
  method: 'speech.dictation.chunk',
  read: rpcResultVariant('dictation-chunk-received', dictationUnreadReplySchema)
})

// Keep transcript reads after the caller’s staleness guard; moving them here would expose property-read failures from superseded dictation.
export const dictationSessionFinish = rpcResultOrThrowMessage({
  name: 'speech.dictation-finish',
  method: 'speech.dictation.finish',
  read: rpcResultVariant('dictation-finished', dictationUnreadReplySchema)
})

// Cancel callers already discarded local state and ignore cleanup failures; declare skip policy even though no caller interprets it.
export const dictationSessionCancel = rpcResultOrSkip({
  name: 'speech.dictation-cancel-or-skip',
  method: 'speech.dictation.cancel',
  read: rpcResultVariant('dictation-cancelled', dictationUnreadReplySchema)
})

import { rpcResultOrThrowMessage } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { dictationSetupSchema, dictationUnreadReplySchema } from './dictation-reply-schema'

export const dictationSetupRead = rpcResultOrThrowMessage({
  name: 'speech.dictation-setup',
  method: 'speech.models.list',
  read: rpcResultVariant('dictation-setup', dictationSetupSchema)
})

// The sheet polls models.list for progress; it never reads the download reply body.
export const dictationModelDownload = rpcResultOrThrowMessage({
  name: 'speech.dictation-model-download',
  method: 'speech.models.download',
  read: rpcResultVariant('dictation-download-started', dictationUnreadReplySchema)
})

// Both writes replace the displayed setup without a refetch.
export const dictationModelDelete = rpcResultOrThrowMessage({
  name: 'speech.dictation-model-delete',
  method: 'speech.models.delete',
  read: rpcResultVariant('dictation-setup', dictationSetupSchema)
})

export const dictationConfigWrite = rpcResultOrThrowMessage({
  name: 'speech.dictation-config',
  method: 'speech.dictation.setup',
  read: rpcResultVariant('dictation-setup', dictationSetupSchema)
})

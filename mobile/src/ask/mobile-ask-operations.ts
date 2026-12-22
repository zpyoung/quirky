import { rpcResultOrThrowMessage } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import {
  askCancelReceiptSchema,
  askCommitReceiptSchema,
  askDraftReceiptSchema
} from './ask-reply-schema'

/** A refusal throws the host's message, which the card shows inline (validation, unknown ask). */
export const askAnswerRun = rpcResultOrThrowMessage({
  name: 'ask.answer',
  method: 'ask.answer',
  read: rpcResultVariant('ask-commit-receipt', askCommitReceiptSchema)
})

export const askCancelRun = rpcResultOrThrowMessage({
  name: 'ask.cancel',
  method: 'ask.cancel',
  read: rpcResultVariant('ask-cancel-receipt', askCancelReceiptSchema)
})

export const askUpdatePartialRun = rpcResultOrThrowMessage({
  name: 'ask.updatePartial',
  method: 'ask.updatePartial',
  read: rpcResultVariant('ask-draft-receipt', askDraftReceiptSchema)
})

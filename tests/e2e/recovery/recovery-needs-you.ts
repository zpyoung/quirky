import type { NeedsYouLedger } from '../../../src/main/needs-you/needs-you-ledger'
import { NEEDS_YOU_METHODS } from '../../../src/main/runtime/rpc/methods/needs-you'
import { DESKTOP_RPC_CALLER } from '../../../src/main/runtime/rpc/rpc-caller-identity'
import { holdKeyOf } from '../../../src/shared/avatar/avatar-hold-keys'
import { PAIRED_DEVICE } from './recovery-projects'

export function workstreamQuestionCard(
  ledger: NeedsYouLedger,
  projectKey: string,
  correlationId: string
): string {
  const holdKey = holdKeyOf({
    kind: 'plugin-approval',
    hostId: 'local',
    pluginKey: 'quirky.workstreams',
    projectKey,
    correlationId
  })
  const itemId = ledger.newestItemId(holdKey)
  if (!itemId) {
    throw new Error(`No card for ${correlationId}`)
  }
  return itemId
}

export async function answerNeedsYouCard(
  runtime: object,
  answer: { itemId: string; optionId: string; from: 'desktop' | 'phone'; text?: string }
): Promise<unknown> {
  const { itemId, optionId, from, text } = answer
  const method = NEEDS_YOU_METHODS.find(({ name }) => name === 'needsYou.answer')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the caller and the runtime members the recovery host gives it.
  const context = {
    runtime,
    ...(from === 'phone'
      ? { caller: { kind: 'paired-device', deviceId: PAIRED_DEVICE }, clientKind: 'mobile' }
      : { caller: DESKTOP_RPC_CALLER })
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the params match `needsYou.answer`, which a direct call does not parse.
  const params = { itemId, optionId, surface: from, ...(text ? { text } : {}) } as never
  return method?.handler(params, context, () => {})
}

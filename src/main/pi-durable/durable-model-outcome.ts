import { mercurySpendRefusalText, type MercurySpendRefusal } from '../../shared/mercury-spend'
import type { PluginAgentModelProblem } from '../../shared/plugins/plugin-agent-model'
import type { MercuryRouteCall } from '../mercury/mercury-messages-relay'

/** Why a model request was not answered. Each kind asks something different of a person. */
export type PiDurableModelOutcome = {
  kind:
    | PluginAgentModelProblem
    | 'unprotected-credential'
    | 'worker-too-old'
    | 'unattended'
    | 'spending'
    | 'rejected-credential'
    | 'credit-exhausted'
    | 'rate-limited'
    | 'interrupted'
    | 'not-sent'
  message: string
}

const HOST = 'the computer that runs this chat'

export function piDurableModelProblem(
  kind: PluginAgentModelProblem,
  model: string
): PiDurableModelOutcome {
  const messages: Record<PluginAgentModelProblem, string> = {
    'missing-credential': `There is no usable key for ${model} on ${HOST}. Add one there with quirky plugin approve-model.`,
    'unavailable-model': `${model} is not approved on ${HOST}. Choose one of the models listed for this chat, or approve it there with quirky plugin approve-model.`,
    'unsupported-effort': `${model} was not approved with that effort on ${HOST}. Choose one of its listed efforts.`,
    'unsupported-subscription': `${model} runs on a subscription sign-in, which this agent can't use. Choose a model that is billed to an API key.`,
    'missing-price': `Quirky has no price for ${model}, so it can't hold it to a spending limit. Approve it again with --rates.`
  }
  return { kind, message: messages[kind] }
}

export const UNATTENDED_REFUSED: PiDurableModelOutcome = {
  kind: 'unattended',
  message:
    'No person asked for this since the agent last started, so no model was called. Send the message again to go on.'
}

export const NOT_SENT: PiDurableModelOutcome = {
  kind: 'not-sent',
  message: "The request was not one Quirky may pass on, so it wasn't sent."
}

export const WORKER_TOO_OLD: PiDurableModelOutcome = {
  kind: 'worker-too-old',
  message: "The installed version of this plugin can't use approved models. Update the plugin."
}

export const spendingRefused = (
  reason: MercurySpendRefusal,
  model: string
): PiDurableModelOutcome =>
  reason === 'price-unavailable'
    ? piDurableModelProblem('missing-price', model)
    : { kind: 'spending', message: mercurySpendRefusalText(reason) }

/** Null for an answered call, and for a provider's refusal its own words already explain. */
export function piDurableCallOutcome(
  call: Readonly<MercuryRouteCall>,
  model: string
): PiDurableModelOutcome | null {
  if (call.spendRefusal) {
    return spendingRefused(call.spendRefusal, model)
  }
  switch (call.fault?.kind) {
    case 'credential-rejected':
      return {
        kind: 'rejected-credential',
        message: `The provider no longer accepts the key for ${model}. Replace it on ${HOST} with quirky plugin approve-model.`
      }
    case 'credit-exhausted':
      return {
        kind: 'credit-exhausted',
        message: `The provider account for ${model} has no credit left.`
      }
    case 'rate-limited':
      return {
        kind: 'rate-limited',
        message: `The provider is limiting requests to ${model}. Wait a little, then send the message again.`
      }
  }
  switch (call.end) {
    case 'unreachable':
    case 'cut':
      return {
        kind: 'interrupted',
        message: `The connection to the provider of ${model} failed. Send the message again to go on.`
      }
    case 'not-sent':
      return piDurableModelProblem('missing-credential', model)
    case 'rejected':
    case 'answered':
      return null
  }
}

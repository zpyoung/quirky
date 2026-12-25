// The plugin that answers what depends on a change, as a chat sees it: one it is granted right now, or
// the reason there is none. Whoever holds a provider must be ready for the next call to refuse it.

import type { ImpactRefusal } from '../../../shared/harness-bridge/change-impact-contract'
import type { HarnessChat } from './chat-capabilities'

export const IMPACT_QUESTIONS = ['trace_flow', 'change_impact'] as const
export type ImpactQuery = (typeof IMPACT_QUESTIONS)[number]
/** The plugin's own tools that a question is made of. */
export type ImpactOperation =
  | ImpactQuery
  | 'refresh_index'
  | 'index_status'
  | 'cancel_refresh'
  | 'read_module'

export type ImpactProvider = {
  pluginKey: string
  /** Shown to the model and the person. */
  name: string
  /** Another one after any change of the plugin, its grants or its approval. */
  generation: string
  projectKey: string
  /** Other questions it lists for chats, such as `compare_behavior`. */
  offers: string[]
  /** More plugins that could have answered. Only this one is asked. */
  others: string[]
}

type NoProvider = Extract<ImpactRefusal, 'no-provider' | 'not-enabled' | 'not-granted' | 'outdated'>
export type ImpactStanding =
  | { status: 'ready'; provider: ImpactProvider }
  | { status: 'unavailable'; reason: NoProvider }

export type ImpactProviderAnswer =
  | { status: 'ok'; value: unknown }
  /** The grant, the approval or the plugin's version is no longer the provider's. */
  | { status: 'gone'; reason: 'not-granted' | 'changed' }
  | { status: 'failed'; code: string }

export type ImpactProviderSource = {
  /** Starts no plugin. */
  standing(chat: HarnessChat): Promise<ImpactStanding>
  call(
    chat: HarnessChat,
    provider: ImpactProvider,
    operation: ImpactOperation,
    input: Record<string, unknown>
  ): Promise<ImpactProviderAnswer>
}

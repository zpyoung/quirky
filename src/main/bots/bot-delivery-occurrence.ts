import { createHash } from 'node:crypto'
import type { BotDeliverySource } from '../../shared/bots/bot-delivery-types'
import type { BotChat } from '../../shared/bots/bot-types'
import type { BotRuntime } from './bot-runtime'
import type { BotTrigger } from './bot-trigger-queue'

/** A stable suffix for an occurrence named by what it says, such as a PR transition's header. */
export function botOccurrenceDigest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 24)
}

/**
 * Takes in one event-driven wake as a durable delivery before anything is sent, then tries it at
 * once. The same occurrence again finds its first delivery, never a second one. Resolves with the
 * chat it reached, or null while it waits, is unknown, or was refused.
 */
export type BotOccurrenceRuntime = Pick<
  BotRuntime,
  'deliveries' | 'flushSome' | 'isRunnable' | 'logUpdate' | 'store'
>

export async function deliverBotOccurrence(
  runtime: BotOccurrenceRuntime,
  occurrence: { occurrenceKey: string; source: BotDeliverySource; trigger: BotTrigger },
  commitSource?: () => boolean
): Promise<BotChat | null> {
  const { trigger, occurrenceKey } = occurrence
  if (trigger.kind === 'review' && !runtime.isRunnable(trigger.botId)) {
    // a hosted review is never kept for a paused bot; its next transition wakes it
    return null
  }
  const taken = runtime.deliveries.intake({ botId: trigger.botId, ...occurrence }, commitSource)
  if (taken === 'full' || taken === 'conflict') {
    runtime.logUpdate(trigger.botId, { event: `delivery-${taken}`, title: trigger.title })
    return null
  }
  if (taken === 'stale') {
    return null
  }
  if (runtime.isRunnable(trigger.botId)) {
    await runtime.flushSome(trigger.botId, 2)
  }
  const row = runtime.deliveries.byOccurrence(trigger.botId, occurrenceKey)
  return row?.state === 'accepted' && row.sessionId !== null
    ? runtime.store.chatBySession(row.sessionId)
    : null
}

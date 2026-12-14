import { botChatAgent, mercuryAdmitsTrigger, type BotMercuryPort } from './bot-mercury-admission'
import type { BotDeliveryRow } from './bot-delivery-rows'
import type { BotStore } from './bot-store'
import type { BotTrigger } from './bot-trigger-queue'

/** Main's admission for a trigger, reporting why it refused; `notify` false logs nothing. */
export function admitBotTrigger(
  mercury: BotMercuryPort | undefined,
  trigger: BotTrigger,
  notify: boolean
): { ok: true } | { ok: false; reason: string } {
  let reason = 'refused'
  const port: BotMercuryPort | undefined = mercury && {
    engine: (botId) => mercury.engine(botId),
    blocked: (botId) => mercury.blocked(botId),
    unattendedReady: (botId) => mercury.unattendedReady?.(botId) === true,
    refused: (botId, refusal) => {
      reason = refusal
      if (notify) {
        mercury.refused(botId, refusal)
      }
    }
  }
  return mercuryAdmitsTrigger(port, trigger) ? { ok: true } : { ok: false, reason }
}

/** Whether a trigger would spend on a metered engine, so it needs a budget: every delivery the
 *  bot runtime sends is Quirky's, never a message you typed. */
export function botTriggerNeedsMetering(
  mercury: BotMercuryPort | undefined,
  trigger: BotTrigger
): boolean {
  return botChatAgent(mercury, trigger.botId) !== 'claude'
}

/** One accepted wake against the bot's usage, and a rewake against the item it woke, if any. */
export function chargeBotWake(
  store: BotStore,
  botId: string,
  rewakeItemId: string | null,
  now: () => number
): void {
  store.addUsage(botId, { wakes: 1 })
  const item = rewakeItemId === null ? null : store.getItem(rewakeItemId)
  if (item !== null) {
    store.saveItem({ ...item, rewakes: item.rewakes + 1, updatedAt: now() })
  }
}

/** The wake of a delivery a receipt proved after its attempt was lost, read from its row. */
export function chargeRecoveredBotWake(
  store: BotStore,
  row: BotDeliveryRow,
  now: () => number
): void {
  const trigger = row.trigger
  if (trigger === null) {
    return
  }
  const itemId =
    trigger.itemId ??
    (row.sessionId === null ? null : (store.chatBySession(row.sessionId)?.itemId ?? null))
  chargeBotWake(store, row.botId, trigger.rewake === true ? itemId : null, now)
}

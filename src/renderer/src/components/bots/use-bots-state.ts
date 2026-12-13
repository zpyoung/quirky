import { useEffect } from 'react'
import { create } from 'zustand'
import type { z } from 'zod'
import { BOTS_CAPABILITY } from '../../../../shared/bots/bot-capability'
import type { BotGmailBindingInput } from '../../../../shared/bots/bot-gmail-config'
import type { BotReviewSelection } from '../../../../shared/bots/bot-review'
import type { BotSlackBindingInput } from '../../../../shared/bots/bot-slack-config'
import type { BotChannel } from '../../../../shared/bots/bot-types'
import type {
  BotsCreateParams,
  BotsGetResult,
  BotsHomeChatResult,
  BotsItemResult,
  BotsListResult
} from '../../../../shared/rpc-contract/bots-params'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import {
  ensureLocalRuntimeCapabilities,
  subscribeLocalRuntimeCapabilitiesKnown
} from '@/runtime/local-runtime-capabilities'

const LOCAL = { kind: 'local' } as const
const BOTS_POLL_MS = 5_000

export type BotsPanelView =
  | { kind: 'home' }
  | { kind: 'item'; itemId: string }
  | { kind: 'settings' }
  | { kind: 'new'; template: string | null }

type BotsDesktopData = {
  /** The local host advertises `bots.v1`. */
  available: boolean
  list: BotsListResult | null
  selectedBotId: string | null
  detail: BotsGetResult | null
  item: BotsItemResult | null
  view: BotsPanelView
}

type BotsDesktopStore = BotsDesktopData & { set: (patch: Partial<BotsDesktopData>) => void }

const EMPTY: BotsDesktopData = {
  available: false,
  list: null,
  selectedBotId: null,
  detail: null,
  item: null,
  view: { kind: 'home' }
}

export const useBotsStore = create<BotsDesktopStore>((set) => ({
  ...EMPTY,
  set: (patch) => set(patch)
}))

let readers = 0
let timer: ReturnType<typeof setInterval> | null = null
let stopCapabilityWatch: (() => void) | null = null
let inFlight: Promise<void> | null = null

async function readOrNull<T>(method: string, params: object): Promise<T | null> {
  try {
    return await callRuntimeRpc<T>(LOCAL, method, params)
  } catch {
    return null
  }
}

async function poll(): Promise<void> {
  const capabilities = await ensureLocalRuntimeCapabilities()
  const store = useBotsStore.getState()
  if (capabilities?.includes(BOTS_CAPABILITY) !== true) {
    if (store.available) {
      store.set(EMPTY)
    }
    return
  }
  const list = await readOrNull<BotsListResult>('bots.list', {})
  const { selectedBotId, view } = useBotsStore.getState()
  const [detail, item] = await Promise.all([
    selectedBotId === null
      ? Promise.resolve(null)
      : readOrNull<BotsGetResult>('bots.get', { botId: selectedBotId }),
    view.kind === 'item'
      ? readOrNull<BotsItemResult>('bots.item', { itemId: view.itemId })
      : Promise.resolve(null)
  ])
  useBotsStore.getState().set({ available: true, list, detail, item })
}

/** Reads bots again now; concurrent callers share one read. */
export function refreshBots(): Promise<void> {
  inFlight ??= poll().finally(() => {
    inFlight = null
  })
  return inFlight
}

function retain(): () => void {
  readers += 1
  if (timer === null) {
    timer = setInterval(() => void refreshBots(), BOTS_POLL_MS)
    stopCapabilityWatch = subscribeLocalRuntimeCapabilitiesKnown(() => void refreshBots())
  }
  void refreshBots()
  return () => {
    readers -= 1
    if (readers === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
      stopCapabilityWatch?.()
      stopCapabilityWatch = null
    }
  }
}

export function useBotsAvailable(enabled = true): boolean {
  useEffect(() => (enabled ? retain() : undefined), [enabled])
  return useBotsStore((s) => s.available)
}

/** Bots on this machine's host, polled while any caller is mounted. */
export function useBots(): BotsDesktopData {
  const available = useBotsAvailable()
  const list = useBotsStore((s) => s.list)
  const selectedBotId = useBotsStore((s) => s.selectedBotId)
  const detail = useBotsStore((s) => s.detail)
  const item = useBotsStore((s) => s.item)
  const view = useBotsStore((s) => s.view)
  return { available, list, selectedBotId, detail, item, view }
}

export function selectBot(botId: string | null, view: BotsPanelView = { kind: 'home' }): void {
  useBotsStore.getState().set({ selectedBotId: botId, view, detail: null, item: null })
  void refreshBots()
}

export function showBotsView(view: BotsPanelView): void {
  useBotsStore.getState().set({ view, item: null })
  void refreshBots()
}

async function mutate<T>(method: string, params: object): Promise<T> {
  try {
    return await callRuntimeRpc<T>(LOCAL, method, params)
  } finally {
    void refreshBots()
  }
}

/** Creates a bot from exactly the words you were shown. */
export function createBot(
  params: z.input<typeof BotsCreateParams>
): Promise<{ bot: { id: string } }> {
  return mutate('bots.create', params)
}

export function cancelBotDraft(draftId: string): Promise<unknown> {
  return mutate('bots.draftCancel', { draftId })
}

export function setBotPaused(botId: string, paused: boolean): Promise<unknown> {
  return mutate('bots.setPaused', { botId, paused })
}

export function setAllBotsPaused(paused: boolean): Promise<unknown> {
  return mutate('bots.setAllPaused', { paused })
}

export function setBotReviewSource(
  botId: string,
  reviewSource: BotReviewSelection | null
): Promise<unknown> {
  return mutate('bots.update', { botId, reviewSource })
}
export function deleteBot(botId: string): Promise<unknown> {
  return mutate('bots.delete', { botId })
}

export function confirmBotSchedule(botId: string): Promise<unknown> {
  return mutate('bots.scheduleConfirm', { botId })
}

export function clearBotSchedule(botId: string): Promise<unknown> {
  return mutate('bots.scheduleClear', { botId })
}

export function resumeBotItem(itemId: string): Promise<unknown> {
  return mutate('bots.itemResume', { itemId })
}

export function reviewBotMemory(
  botId: string,
  proposalId: string,
  accept: boolean
): Promise<unknown> {
  return mutate('bots.memoryReview', { botId, proposalId, accept })
}

export function undoBotMemory(botId: string, rowId: string): Promise<unknown> {
  return mutate('bots.memoryUndo', { botId, rowId })
}

export function connectBotSlack(): Promise<unknown> {
  return mutate('bots.slackConnect', {})
}

export function configureBotSlack(
  botId: string,
  expectedBindingId: string | null,
  binding: BotSlackBindingInput | null
): Promise<unknown> {
  return mutate('bots.slackConfigure', { botId, expectedBindingId, binding })
}

export function disconnectBotSlack(workspaceId: string): Promise<unknown> {
  return mutate('bots.slackDisconnect', { workspaceId })
}

export function connectBotGmail(): Promise<unknown> {
  return mutate('bots.gmailConnect', {})
}

export function configureBotGmail(
  botId: string,
  expectedBindingId: string | null,
  binding: BotGmailBindingInput | null
): Promise<unknown> {
  return mutate('bots.gmailConfigure', { botId, expectedBindingId, binding })
}

export function disconnectBotGmail(accountEmail: string): Promise<unknown> {
  return mutate('bots.gmailDisconnect', { accountEmail })
}

export function grantBotGmailRecipient(botId: string, recipient: string): Promise<unknown> {
  return mutate('bots.gmailGrant', { botId, recipient })
}

export function revokeBotGmailRecipient(ruleId: string): Promise<unknown> {
  return mutate('avatar.ruleRemove', { ruleId })
}

/** Your decision on a delivery that stopped or waits; the host refuses one that changed. */
export function decideBotDelivery(
  botId: string,
  deliveryId: string,
  action: 'retry' | 'discard' | 'confirm'
): Promise<unknown> {
  return mutate('bots.delivery', { botId, deliveryId, action })
}

export function tidyBotNow(botId: string): Promise<{ ok: boolean; result?: string }> {
  return mutate('bots.tidyNow', { botId })
}

export function readBotHomeChat(botId: string): Promise<BotsHomeChatResult> {
  return callRuntimeRpc<BotsHomeChatResult>(LOCAL, 'bots.homeChat', { botId })
}

/** Switching a channel in Settings is your confirmation; the host records it as yours. */
export function updateBotChannels(botId: string, channels: BotChannel[]): Promise<unknown> {
  return mutate('bots.update', { botId, channels })
}

/** Makes the SOUL.md edit you saw, named by its hash, the bot's instructions from its next run. */
export function applyBotSoul(botId: string, hash: string): Promise<unknown> {
  return mutate('bots.soulApply', { botId, hash })
}

/** Puts SOUL.md back to the instructions the bot runs on. */
export function discardBotSoul(botId: string, hash: string): Promise<unknown> {
  return mutate('bots.soulDiscard', { botId, hash })
}

export function reopenBotSettlement(itemId: string): Promise<unknown> {
  return mutate('avatar.reopen', { itemId })
}

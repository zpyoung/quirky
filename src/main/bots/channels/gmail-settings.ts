import { z } from 'zod'
import { BotGmailBindingSchema, type BotGmailBinding } from '../../../shared/bots/bot-gmail-config'
import type { AvatarStores } from '../../avatar/avatar-stores'
import type { BotStore } from '../bot-store'
import { BotDeliveryStore } from '../bot-delivery-store'
import { gmailId } from './gmail-api'

const BINDING_PREFIX = 'gmail-binding:'
const CURSOR_PREFIX = 'gmail-cursor:'
const ROUTE_PREFIX = 'gmail-route:'
const DRAFT_PREFIX = 'gmail-draft:'

const bindingIdentity = z.object({ accountEmail: z.string(), id: z.string() })
const bindingOwner = z.object({ botId: z.string(), bindingId: z.string() })
const draftAccount = z.object({ reply: z.object({ accountEmail: z.string() }) })
const cursorOwner = z.object({ accountEmail: z.string(), botId: z.string().optional() })

export const gmailCredentialsSetting = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  refreshToken: z.string(),
  accountEmail: z.string()
})
export const gmailCursorSetting = cursorOwner.extend({
  historyId: z.string(),
  checkedAt: z.number()
})
export const gmailRouteSetting = bindingOwner.extend({
  replyTo: z.object({ messageId: gmailId, recipient: z.string() }).nullable()
})
export const gmailDraftSetting = bindingOwner.extend({
  chatId: z.string(),
  sessionId: z.string(),
  draftId: gmailId,
  reply: draftAccount.shape.reply.extend({
    threadId: gmailId,
    recipient: z.string(),
    subject: z.string(),
    text: z.string(),
    inReplyTo: z.string(),
    digest: z.string()
  })
})

export function readGmailBinding(store: BotStore, botId: string): BotGmailBinding | null {
  const binding = BotGmailBindingSchema.safeParse(store.getSetting(`${BINDING_PREFIX}${botId}`))
  return binding.success ? binding.data : null
}

export function gmailBindingsForAccount(store: BotStore, accountEmail: string) {
  return store.listSettings(BINDING_PREFIX).flatMap(({ key, value }) => {
    const binding = bindingIdentity.safeParse(value)
    return binding.success && binding.data.accountEmail === accountEmail
      ? [{ key, botId: key.slice(BINDING_PREFIX.length), bindingId: binding.data.id }]
      : []
  })
}

export function gmailSendingRules(rules: AvatarStores['rules'], botId: string) {
  return rules
    .listActive()
    .flatMap((rule) =>
      rule.scope.kind === 'bot' &&
      rule.scope.id === botId &&
      rule.action?.verb === 'bot_gmail_send' &&
      rule.action.effect === 'allow' &&
      rule.action.recipient !== undefined
        ? [{ id: rule.id, recipient: rule.action.recipient }]
        : []
    )
}

type PurgeScope =
  | { accountEmail: string; bindingIds: string[] }
  | { botId: string; bindingId?: string; onlyBindingId?: never }
  | { botId: string; onlyBindingId: string; bindingId?: never }

export function purgeGmailSettings(store: BotStore, scope: PurgeScope): void {
  const account = 'accountEmail' in scope ? scope.accountEmail : undefined
  const botId = 'botId' in scope && scope.onlyBindingId === undefined ? scope.botId : undefined
  const bindingIds = new Set('bindingIds' in scope ? scope.bindingIds : [])
  if ('botId' in scope) {
    const id = scope.onlyBindingId ?? scope.bindingId
    if (id !== undefined) {
      bindingIds.add(id)
    }
    if (scope.onlyBindingId === undefined) {
      for (const { channel } of store.listChats(scope.botId, Number.MAX_SAFE_INTEGER)) {
        if (channel?.kind === 'gmail') {
          bindingIds.add(channel.bindingId)
        }
      }
      for (const { trigger } of new BotDeliveryStore(store.database).list(scope.botId)) {
        if (trigger?.channel?.kind === 'gmail') {
          bindingIds.add(trigger.channel.bindingId)
        }
      }
    }
  }
  const routePrefix = account === undefined ? ROUTE_PREFIX : `${ROUTE_PREFIX}${account}:`
  for (const { key, value } of store.listSettings(routePrefix)) {
    const owner = bindingOwner.safeParse(value)
    if (
      account !== undefined ||
      (owner.success && (owner.data.botId === botId || bindingIds.has(owner.data.bindingId)))
    ) {
      if (owner.success) {
        bindingIds.add(owner.data.bindingId)
      }
      store.deleteSetting(key)
    }
  }
  for (const { key, value } of store.listSettings(DRAFT_PREFIX)) {
    const owner = bindingOwner.safeParse(value)
    const draft = draftAccount.safeParse(value)
    if (
      value === null ||
      (draft.success && draft.data.reply.accountEmail === account) ||
      (owner.success && (owner.data.botId === botId || bindingIds.has(owner.data.bindingId)))
    ) {
      if (owner.success) {
        bindingIds.add(owner.data.bindingId)
      }
      store.deleteSetting(key)
    }
  }
  for (const { key, value } of store.listSettings(CURSOR_PREFIX)) {
    const owner = cursorOwner.safeParse(value)
    if (
      bindingIds.has(key.slice(CURSOR_PREFIX.length)) ||
      (owner.success &&
        (owner.data.accountEmail === account ||
          (botId !== undefined && owner.data.botId === botId)))
    ) {
      store.deleteSetting(key)
    }
  }
}

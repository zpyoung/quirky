import { BOT_SEED_JOURNAL_LINES } from '../../../../shared/bots/bot-limits'
import { botTemplate, templateSchedule } from '../../../../shared/bots/bot-templates'
import {
  BotsChatsParams,
  BotsCreateParams,
  BotsDeleteParams,
  BotsDraftCancelParams,
  BotsGmailConfigureParams,
  BotsGmailConnectParams,
  BotsGmailDisconnectParams,
  BotsGmailGrantParams,
  BotsGetParams,
  BotsHomeChatParams,
  BotsItemParams,
  BotsItemResumeParams,
  BotsLegacyPurgeParams,
  BotsListParams,
  BotsMemoryReviewParams,
  BotsMemoryUndoParams,
  BotsScheduleParams,
  BotsSetAllPausedParams,
  BotsSetPausedParams,
  BotsSlackConfigureParams,
  BotsSlackConnectParams,
  BotsSlackDisconnectParams,
  BotsSoulSettleParams,
  BotsTidyNowParams,
  BotsUpdateParams,
  type BotSummary,
  type BotsBotResult,
  type BotsChatsResult,
  type BotsCreateResult,
  type BotsGetResult,
  type BotsHomeChatResult,
  type BotsItemResult,
  type BotsLegacyRecordsResult,
  type BotsListResult,
  type BotsOkResult
} from '../../../../shared/rpc-contract/bots-params'
import type { BotDefinition } from '../../../../shared/bots/bot-types'
import { hostChatWorkspaceSelector } from '../../../agent-launch/host-chat-launch'
import type { BotServices } from '../../../bots/bot-services'
import { BotSoulError } from '../../../bots/bot-soul'
import { defineMethod } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { hasUserTransportProvenance } from '../user-transport-provenance'
import {
  assertBotOwner,
  assertBotReader,
  notFound,
  requireBot,
  requireBots
} from './bot-rpc-access'

function soulRefusal(error: unknown): unknown {
  if (!(error instanceof BotSoulError)) {
    return error
  }
  if (error.code === 'not_found') {
    return notFound('That bot')
  }
  return new PublicRpcError('conflict', error.code, [], undefined, error.message)
}

function summarize(bound: BotServices, bot: BotDefinition): BotSummary {
  const { store } = bound.runtime
  const open = store.listOpenItems(bot.id)
  const chats = store.listChats(bot.id, 1)
  const newest = store.listItems(bot.id, 1)[0] ?? null
  return {
    bot,
    openItems: open.length,
    needsYou: open.filter((item) => item.status === 'needs-you').length,
    working: open.some((item) => item.status === 'working'),
    newestLine: newest === null ? null : `#${newest.number} ${newest.title}`,
    lastActiveAt: chats[0]?.lastActiveAt ?? null
  }
}

/** The Bots section, bot settings and items for the desktop and phone, gated on `bots.v1`. */
export const BOT_METHODS = [
  defineMethod({
    name: 'bots.list',
    permission: 'workspace',
    params: BotsListParams,
    handler: (_params, context): BotsListResult => {
      assertBotReader(context)
      const bound = requireBots(context)
      return {
        bots: bound.runtime.store.listBots().map((bot) => summarize(bound, bot)),
        allPaused: bound.runtime.allPaused(),
        drafts: bound.runtime.store.listPendingDrafts()
      }
    }
  }),
  defineMethod({
    name: 'bots.get',
    permission: 'workspace',
    params: BotsGetParams,
    handler: async (params, context): Promise<BotsGetResult> => {
      assertBotReader(context)
      const bound = requireBots(context)
      const bot = requireBot(bound, params.botId)
      const { store } = bound.runtime
      const home = store.getHomeChat(bot.id)
      const files = await bound.runtime.filesFor(bot)
      const tidy = bound.scheduler.tidyState(bot.id)
      return {
        bot,
        allPaused: bound.runtime.allPaused(),
        items: store.listItems(bot.id),
        chats:
          home === null
            ? store.listChats(bot.id, 50)
            : [home, ...store.listChats(bot.id, 49).filter(({ id }) => id !== home.id)],
        waits: store.listPendingWaits(bot.id),
        usage: store.usage(bot.id),
        memory: await files.readMemory(),
        journal: await files.recentJournal(BOT_SEED_JOURNAL_LINES),
        history: store.listMemoryHistory(bot.id, 10).map(({ id, at, kind, summary, undone }) => ({
          id,
          at,
          kind,
          summary,
          undone
        })),
        memoryProposals: store.listMemoryProposals(bot.id),
        ...(hasUserTransportProvenance(context.caller, context.clientKind)
          ? {
              slack: bound.slack.settings(bot.id),
              gmail: bound.gmail.settings(bot.id),
              reviewRepositories: bound.reviewRepositories()
            }
          : {}),
        tidyUp: tidy === null ? null : { lastSlot: tidy.lastSlot, lastResult: tidy.lastResult },
        queued: bound.runtime.queuedCount(bot.id),
        homeChatId: home?.id ?? null,
        soulPending: await bound.soul.pending(bot),
        soulPath: bound.soulPath(bot.id)
      }
    }
  }),
  defineMethod({
    name: 'bots.chats',
    permission: 'workspace',
    params: BotsChatsParams,
    handler: (params, context): BotsChatsResult => {
      assertBotReader(context)
      const bound = requireBots(context)
      const bot = requireBot(bound, params.botId)
      return bound.runtime.store.listTriggerChatPage(bot.id, params.before)
    }
  }),
  defineMethod({
    name: 'bots.legacyRecords',
    permission: 'workspace',
    params: BotsListParams,
    handler: (_params, context): Promise<BotsLegacyRecordsResult> => {
      assertBotOwner(context)
      return requireBots(context).legacyChannelRecords.list()
    }
  }),
  defineMethod({
    name: 'bots.legacyPurge',
    permission: 'workspace',
    params: BotsLegacyPurgeParams,
    handler: async ({ kind, id }, context): Promise<BotsOkResult> => {
      assertBotOwner(context)
      if (!(await requireBots(context).legacyChannelRecords.purge(kind, id))) {
        throw notFound('That legacy record')
      }
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.item',
    permission: 'workspace',
    params: BotsItemParams,
    handler: (params, context): BotsItemResult => {
      assertBotReader(context)
      const { store } = requireBots(context).runtime
      const item = store.getItem(params.itemId)
      if (item === null) {
        throw notFound('That item')
      }
      const outsider = item.chatId === null ? null : store.getChat(item.chatId)?.channel?.outsider
      return {
        item,
        activity: store.listActivity(item.id),
        waits: store.listItemWaits(item.id),
        ...(outsider == null ? {} : { outsider })
      }
    }
  }),
  defineMethod({
    name: 'bots.create',
    permission: 'workspace',
    params: BotsCreateParams,
    handler: async (params, context): Promise<BotsCreateResult> => {
      assertBotOwner(context)
      const bound = requireBots(context)
      const { store } = bound.runtime
      const draft = params.draftId === undefined ? null : store.getDraft(params.draftId)
      if (params.draftId !== undefined && (draft === null || draft.state !== 'pending')) {
        throw new PublicRpcError(
          'conflict',
          'draft_state',
          [],
          undefined,
          'That draft is no longer waiting.'
        )
      }
      const template = botTemplate(params.template ?? draft?.template ?? null)
      const schedule =
        draft?.schedule ??
        templateSchedule(template, Intl.DateTimeFormat().resolvedOptions().timeZone)
      const bot = await bound.runtime.create({
        name: params.name,
        instructions: params.instructions,
        channels: params.channels,
        template: template?.key ?? null,
        schedule: schedule === null ? null : { ...schedule, confirmedAt: null, nextRunAt: null }
      })
      if (draft !== null) {
        store.saveDraft({ ...draft, state: 'created' })
      }
      return { bot }
    }
  }),
  defineMethod({
    name: 'bots.draftCancel',
    permission: 'workspace',
    params: BotsDraftCancelParams,
    handler: (params, context): BotsOkResult => {
      assertBotOwner(context)
      const { store } = requireBots(context).runtime
      const draft = store.getDraft(params.draftId)
      if (draft === null || draft.state !== 'pending') {
        return { ok: false }
      }
      store.saveDraft({ ...draft, state: 'canceled' })
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.update',
    permission: 'workspace',
    params: BotsUpdateParams,
    handler: async ({ botId, reviewSource, ...patch }, context): Promise<BotsBotResult> => {
      assertBotOwner(context)
      const bound = requireBots(context)
      requireBot(bound, botId)
      // pressing a settings control is your confirmation, so the change is recorded as yours
      const updated =
        reviewSource === undefined
          ? { bot: await bound.runtime.update(botId, patch, { by: 'owner' }) }
          : await bound.updateReviewSource(botId, reviewSource, patch)
      if (updated === null) {
        throw new PublicRpcError(
          'conflict',
          'review_repository_changed',
          [],
          undefined,
          'Could not verify the review repository and signed-in account. Choose the repository again in Bot settings.'
        )
      }
      const { bot } = updated
      if (bot === null) {
        throw notFound('That bot')
      }
      return { bot }
    }
  }),
  defineMethod({
    name: 'bots.soulApply',
    permission: 'workspace',
    params: BotsSoulSettleParams,
    handler: async ({ botId, hash }, context): Promise<BotsBotResult> => {
      assertBotOwner(context)
      try {
        return { bot: await requireBots(context).soul.apply(botId, hash) }
      } catch (error) {
        throw soulRefusal(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.soulDiscard',
    permission: 'workspace',
    params: BotsSoulSettleParams,
    handler: async ({ botId, hash }, context): Promise<BotsBotResult> => {
      assertBotOwner(context)
      try {
        return { bot: await requireBots(context).soul.discard(botId, hash) }
      } catch (error) {
        throw soulRefusal(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.setPaused',
    permission: 'workspace',
    params: BotsSetPausedParams,
    handler: (params, context): BotsBotResult => {
      assertBotOwner(context)
      const bot = requireBots(context).runtime.setPaused(params.botId, params.paused)
      if (bot === null) {
        throw notFound('That bot')
      }
      return { bot }
    }
  }),
  defineMethod({
    name: 'bots.setAllPaused',
    permission: 'workspace',
    params: BotsSetAllPausedParams,
    handler: (params, context): BotsOkResult => {
      assertBotOwner(context)
      requireBots(context).runtime.setAllPaused(params.paused)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.delete',
    permission: 'workspace',
    params: BotsDeleteParams,
    handler: async (params, context): Promise<BotsOkResult> => {
      assertBotOwner(context)
      return { ok: (await requireBots(context).runtime.delete(params.botId)) !== null }
    }
  }),
  defineMethod({
    name: 'bots.scheduleConfirm',
    permission: 'workspace',
    params: BotsScheduleParams,
    handler: (params, context): BotsBotResult => {
      assertBotOwner(context)
      const bot = requireBots(context).runtime.confirmSchedule(params.botId)
      if (bot === null) {
        throw notFound('That schedule')
      }
      return { bot }
    }
  }),
  defineMethod({
    name: 'bots.scheduleClear',
    permission: 'workspace',
    params: BotsScheduleParams,
    handler: (params, context): BotsBotResult => {
      assertBotOwner(context)
      const bot = requireBots(context).runtime.clearSchedule(params.botId)
      if (bot === null) {
        throw notFound('That bot')
      }
      return { bot }
    }
  }),
  defineMethod({
    name: 'bots.itemResume',
    permission: 'workspace',
    params: BotsItemResumeParams,
    handler: async (params, context): Promise<BotsOkResult> => {
      assertBotOwner(context)
      return { ok: (await requireBots(context).runtime.resumeAndWake(params.itemId)) !== null }
    }
  }),
  defineMethod({
    name: 'bots.memoryReview',
    permission: 'workspace',
    params: BotsMemoryReviewParams,
    handler: async ({ botId, proposalId, accept }, context): Promise<BotsOkResult> => {
      assertBotOwner(context)
      return {
        ok: await requireBots(context).runtime.reviewMemoryProposal(botId, proposalId, accept)
      }
    }
  }),
  defineMethod({
    name: 'bots.memoryUndo',
    permission: 'workspace',
    params: BotsMemoryUndoParams,
    handler: async (params, context): Promise<BotsOkResult> => {
      assertBotOwner(context)
      return { ok: await requireBots(context).runtime.undoMemory(params.botId, params.rowId) }
    }
  }),
  defineMethod({
    name: 'bots.gmailConnect',
    permission: 'workspace',
    params: BotsGmailConnectParams,
    handler: async (_params, context) => {
      if (context.caller?.kind !== 'desktop') {
        throw new PublicRpcError(
          'unauthorized',
          'caller_not_allowed',
          [],
          undefined,
          'Connect Gmail from the desktop running the bots.'
        )
      }
      const { gmail, pickCredentials, openGmailAuthorization } = requireBots(context)
      const document = await pickCredentials('Choose Google OAuth desktop client JSON')
      return {
        accountEmail:
          document === null ? null : await gmail.connect(document, openGmailAuthorization)
      }
    }
  }),
  defineMethod({
    name: 'bots.gmailConfigure',
    permission: 'workspace',
    params: BotsGmailConfigureParams,
    handler: async ({ botId, expectedBindingId, binding }, context) => {
      assertBotOwner(context)
      const bound = requireBots(context)
      requireBot(bound, botId)
      return { binding: await bound.gmail.configure(botId, expectedBindingId, binding) }
    }
  }),
  defineMethod({
    name: 'bots.gmailDisconnect',
    permission: 'workspace',
    params: BotsGmailDisconnectParams,
    handler: async ({ accountEmail }, context): Promise<BotsOkResult> => {
      assertBotOwner(context)
      await requireBots(context).gmail.disconnect(accountEmail)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.gmailGrant',
    permission: 'workspace',
    params: BotsGmailGrantParams,
    handler: ({ botId, recipient }, context) => {
      assertBotOwner(context)
      const bound = requireBots(context)
      requireBot(bound, botId)
      return { ruleId: bound.gmail.grantRecipient(botId, recipient) }
    }
  }),
  defineMethod({
    name: 'bots.slackConnect',
    permission: 'workspace',
    params: BotsSlackConnectParams,
    handler: async (_params, context) => {
      if (context.caller?.kind !== 'desktop') {
        throw new PublicRpcError(
          'unauthorized',
          'caller_not_allowed',
          [],
          undefined,
          'Connect Slack from the desktop running the bots.'
        )
      }
      const { slack, pickCredentials } = requireBots(context)
      const document = await pickCredentials('Choose Slack credentials JSON')
      return { connection: document === null ? null : await slack.connect(document) }
    }
  }),
  defineMethod({
    name: 'bots.slackConfigure',
    permission: 'workspace',
    params: BotsSlackConfigureParams,
    handler: async ({ botId, expectedBindingId, binding }, context) => {
      assertBotOwner(context)
      const bound = requireBots(context)
      requireBot(bound, botId)
      return { binding: await bound.slack.configure(botId, expectedBindingId, binding) }
    }
  }),
  defineMethod({
    name: 'bots.slackDisconnect',
    permission: 'workspace',
    params: BotsSlackDisconnectParams,
    handler: async ({ workspaceId }, context): Promise<BotsOkResult> => {
      assertBotOwner(context)
      await requireBots(context).slack.disconnect(workspaceId)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.tidyNow',
    permission: 'workspace',
    params: BotsTidyNowParams,
    handler: async (params, context): Promise<BotsOkResult> => {
      assertBotOwner(context)
      const bound = requireBots(context)
      const bot = requireBot(bound, params.botId)
      const result = await bound.scheduler.tidyUp(bot, Date.now())
      return { ok: ['applied', 'no-change', 'unchanged'].includes(result), result }
    }
  }),
  defineMethod({
    name: 'bots.homeChat',
    permission: 'workspace',
    params: BotsHomeChatParams,
    handler: async (params, context): Promise<BotsHomeChatResult> => {
      assertBotOwner(context)
      const bound = requireBots(context)
      const bot = requireBot(bound, params.botId)
      const chat = bound.runtime.homeChat(bot.id)
      if (chat === null || chat.sessionId === null) {
        throw new PublicRpcError(
          'unavailable',
          'bot_home_starting',
          [],
          undefined,
          'The Home chat is still starting.'
        )
      }
      const home = await bound.runtime.home(bot)
      const scope = await context.runtime.showTerminalWorkspaceLaunchScope(
        hostChatWorkspaceSelector(home.workspaceKey)
      )
      return { sessionId: chat.sessionId, tabId: chat.tabId, worktreeId: scope.id }
    }
  })
]

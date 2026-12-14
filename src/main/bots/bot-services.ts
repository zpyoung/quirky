import type { BotReviewRepository } from '../../shared/bots/bot-review'
import type { RuntimeConstructionServices } from '../runtime/construction/runtime-construction-services'
import type { BotAssignments } from './bot-assignment-outcomes'
import type { BotLegacyChannelRecords } from './bot-legacy-channel-records'
import type { BotRuntime } from './bot-runtime'
import type { BotScheduler } from './bot-scheduler'
import type { BotSoul } from './bot-soul'
import type { BotSlackService } from './channels/slack-service'
import type { BotGmailService } from './channels/gmail-service'
import type { BotReviewChannel } from './channels/review-channel'

export type BotServices = {
  runtime: BotRuntime
  /** Durable assignments; absent from a host that predates them. */
  assignments?: BotAssignments
  scheduler: BotScheduler
  soul: BotSoul
  /** Where a bot's SOUL.md lives, for the settings hint. */
  soulPath(botId: string): string
  legacyChannelRecords: BotLegacyChannelRecords
  slack: BotSlackService
  pickCredentials(title: string): Promise<string | null>
  gmail: BotGmailService
  reviewRepositories(): BotReviewRepository[]
  updateReviewSource: BotReviewChannel['updateSource']
  openGmailAuthorization(url: string): Promise<void>
}

// keyed by the root runtime class so mixin layers below QuirkyRuntimeService can look it up
const services = new WeakMap<RuntimeConstructionServices, BotServices>()

export function bindBotServices(
  runtime: RuntimeConstructionServices,
  bound: BotServices | null
): void {
  if (bound === null) {
    services.delete(runtime)
  } else {
    services.set(runtime, bound)
  }
}

export function getBotServices(runtime: RuntimeConstructionServices): BotServices | null {
  return services.get(runtime) ?? null
}

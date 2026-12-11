import type { RuntimeConstructionServices } from '../runtime/construction/runtime-construction-services'
import type { BotRuntime } from './bot-runtime'
import type { BotScheduler } from './bot-scheduler'
import type { BotSoul } from './bot-soul'
import type { BotSlackService } from './channels/slack-service'
import type { BotGmailService } from './channels/gmail-service'

export type BotServices = {
  runtime: BotRuntime
  scheduler: BotScheduler
  soul: BotSoul
  /** Where a bot's SOUL.md lives, for the settings hint. */
  soulPath(botId: string): string
  slack: BotSlackService
  pickCredentials(title: string): Promise<string | null>
  gmail: BotGmailService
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

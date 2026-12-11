import type { InboxItemInput, InboxItemSource } from '../../shared/avatar/avatar-types'

export type BotAskOrigin = Pick<InboxItemSource, 'botItemId' | 'botOrigin'>
export type BotAskSource = {
  hostId: string
  paneKey: string | null
  sessionId?: string
  canSettle: boolean
}

export type BotWorkerApproval = {
  botSessionId: string
  hostId: string
  workerSessionId: string
  requestId: string
  revision: number
  ruleId: string
}

export type BotWorkerAskBinding = {
  origin(itemId: string): BotAskOrigin
  offer(input: InboxItemInput, source: BotAskSource): InboxItemInput | null
  ended(holdKey: string): void
  reconcileSession(sessionId: string, pending: ReadonlySet<string>): void
  holds(holdKey: string): boolean
}

let binding: BotWorkerAskBinding | null = null

export function bindBotWorkerAsks(next: BotWorkerAskBinding | null): void {
  binding = next
}

export function botWorkerAsks(): BotWorkerAskBinding | null {
  return binding
}

export function routeBotWorkerAsk(
  input: InboxItemInput,
  source: BotAskSource
): InboxItemInput | null {
  if (binding === null) {
    return input
  }
  try {
    return binding.offer(input, source)
  } catch {
    console.warn('[bots] Could not delegate a worker request')
    return input
  }
}

import { z } from 'zod'
import type {
  AgentSessionContextUsage,
  AgentSessionTokenUsage
} from '../../shared/agent-session-context-usage'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect } from './acp-dialects/acp-dialect'
import type { SessionUpdate, UsageUpdate } from './generated/acp-protocol.generated'

export class AcpContextTimeline {
  private window?: { tokens: number; capturedAt: number }
  /** The context usage the agent last reported, which a prompt's output restates. */
  private used?: AgentSessionTokenUsage

  models(
    models: unknown,
    at: number,
    dialect: AcpDialect,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    const tokens = dialect.contextWindow?.(models)
    return tokens === undefined ? [] : this.update({ window: { tokens, capturedAt: at } }, join)
  }

  update(usage: AgentSessionContextUsage, join: ProviderTimelineJoin): ProviderTimelineEvent[] {
    this.window = usage.window ?? this.window
    if (usage.used) {
      this.used = usage.used.kind === 'estimate' ? usage.used.usage : undefined
    }
    return [
      {
        type: 'context.usage',
        usage: { ...usage, ...(this.window ? { window: this.window } : {}) },
        join
      }
    ]
  }

  noteUpdate(update: SessionUpdate | undefined): void {
    if (update?.sessionUpdate === 'usage_update') {
      this.used = {
        inputTokens: update.used,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        outputTokens: 0
      }
    }
  }

  /** The prompt's output tokens over the context size last reported, so no meter moves; nothing
   *  before the agent reported a size. */
  promptOutput(
    outputTokens: number,
    at: number,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    if (this.used === undefined) {
      return []
    }
    return this.update(
      {
        used: {
          kind: 'estimate',
          capturedAt: at,
          usage: { ...this.used, outputTokens }
        }
      },
      join
    )
  }

  /** Replayed history is dropped except what it says about the context window. */
  history(
    update: SessionUpdate | undefined,
    usage: AgentSessionContextUsage | undefined,
    at: number,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    const events = usage ? this.update(usage, join) : []
    if (update?.sessionUpdate === 'usage_update') {
      events.push({ type: 'context.usage', usage: acpWindowUsage(update, at), join })
    }
    return events
  }
}

export function acpWindowUsage(update: UsageUpdate, at: number): AgentSessionContextUsage {
  const cost = update.cost
  return {
    ...(cost && cost.currency === 'USD' && cost.amount >= 0
      ? { sessionCost: { usd: cost.amount, capturedAt: at } }
      : {}),
    window: { tokens: update.size, capturedAt: at },
    used: {
      kind: 'estimate',
      capturedAt: at,
      usage: {
        inputTokens: update.used,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        outputTokens: 0
      }
    }
  }
}

export const acpNotificationEnvelopeSchema = z.looseObject({
  sessionId: z.string(),
  update: z.looseObject({ sessionUpdate: z.string() }),
  _meta: z.looseObject({ isReplay: z.boolean().optional() }).nullish()
})

import { z } from 'zod'
import {
  contextTokensFromUsage,
  type AgentSessionContextUsage,
  type AgentSessionTokenUsage
} from '../../shared/agent-session-context-usage'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'
import { piRpcUsageSchema, type PiRpcModel } from './rpc-protocol'
import type { TrajectoryLiveContext, TrajectoryLiveSpend } from './rpc-progress-summary'

const spentSchema = z.object({
  cost: z.number().finite().nonnegative(),
  tokens: z.object({ total: z.number().nonnegative() })
})

const statsSchema = z.object({
  contextUsage: z
    .object({
      tokens: z.number().nonnegative().nullable().optional(),
      contextWindow: z.number().positive(),
      percent: z.number().nullable().optional()
    })
    .optional()
})

function usedTokens({
  input,
  output,
  cacheRead,
  cacheWrite
}: z.infer<typeof piRpcUsageSchema>): boolean {
  return input + output + cacheRead + cacheWrite > 0
}

export class PiRpcContextUsage {
  private model?: PiRpcModel
  private compactedTokens?: number
  private hasUnpricedMessage = false
  /** What the chat was last told, so the inspector never shows another figure. */
  private told: AgentSessionContextUsage = {}
  private lastResponse?: AgentSessionTokenUsage

  private tell(usage: AgentSessionContextUsage): ProviderTimelineEvent[] {
    this.told = { ...this.told, ...usage }
    return [{ type: 'context.usage', usage }]
  }

  compacting(): ProviderTimelineEvent[] {
    this.compactedTokens = undefined
    return this.tell({ used: { kind: 'unknown', capturedAt: Date.now() } })
  }

  compacted(result: unknown): void {
    const parsed = z.object({ estimatedTokensAfter: z.number().nonnegative() }).safeParse(result)
    this.compactedTokens = parsed.success ? parsed.data.estimatedTokensAfter : undefined
  }

  setModel(model: PiRpcModel | undefined, at: number): ProviderTimelineEvent[] {
    const changed = model?.id !== this.model?.id || model?.provider !== this.model?.provider
    this.model = model
    if (changed) {
      this.told = { sessionCost: this.told.sessionCost }
    }
    return model?.contextWindow && model.contextWindow > 0
      ? this.tell({
          window: { tokens: model.contextWindow, capturedAt: at },
          ...(changed ? { used: { kind: 'unknown' as const, capturedAt: at } } : {})
        })
      : []
  }

  live(value: unknown, at: number): ProviderTimelineEvent[] {
    const usage = piRpcUsageSchema.safeParse(value)
    if (!usage.success || !usedTokens(usage.data)) {
      return []
    }
    this.compactedTokens = undefined
    this.lastResponse = {
      inputTokens: usage.data.input,
      outputTokens: usage.data.output,
      cacheCreationInputTokens: usage.data.cacheWrite,
      cacheReadInputTokens: usage.data.cacheRead
    }
    return this.tell({ used: { kind: 'estimate', usage: this.lastResponse, capturedAt: at } })
  }

  /** Pi's total leaves out a message whose model has no known price, so it is then too low. */
  finished(value: unknown): void {
    const usage = piRpcUsageSchema.safeParse(value)
    this.hasUnpricedMessage ||=
      usage.success && usedTokens(usage.data) && (usage.data.cost?.total ?? 0) <= 0
  }

  stats(value: unknown, at: number): ProviderTimelineEvent[] {
    const usage = { ...this.spent(value, at), ...this.contextOf(value, at) }
    return Object.keys(usage).length > 0 ? this.tell(usage) : []
  }

  /** Pi shows no price as zero, which isn't free: `undefined` withdraws an earlier total. */
  private spent(value: unknown, at: number): AgentSessionContextUsage {
    const { data } = spentSchema.safeParse(value)
    if (!data || (data.cost === 0 && data.tokens.total === 0)) {
      return {}
    }
    const isKnown = data.cost > 0 && !this.hasUnpricedMessage
    return {
      sessionCost: isKnown ? { usd: data.cost, capturedAt: at, quality: 'estimated' } : undefined
    }
  }

  private contextOf(value: unknown, at: number): AgentSessionContextUsage {
    const parsed = statsSchema.safeParse(value)
    const context = parsed.success ? parsed.data.contextUsage : undefined
    if (!context) {
      return {}
    }
    return {
      window: { tokens: context.contextWindow, capturedAt: at },
      used:
        context.tokens == null
          ? this.compactedTokens === undefined
            ? { kind: 'unknown', capturedAt: at }
            : {
                kind: 'estimate',
                usage: {
                  inputTokens: this.compactedTokens,
                  outputTokens: 0,
                  cacheCreationInputTokens: 0,
                  cacheReadInputTokens: 0
                },
                capturedAt: at
              }
          : {
              kind: 'report',
              model: this.model ? `${this.model.provider}/${this.model.id}` : 'unknown',
              usedTokens: context.tokens,
              windowTokens: context.contextWindow,
              percentage: context.percent ?? (context.tokens / context.contextWindow) * 100,
              categories: [],
              capturedAt: at
            }
    }
  }

  snapshot(): { context: TrajectoryLiveContext; spend: TrajectoryLiveSpend } {
    const { window, used, sessionCost } = this.told
    return {
      context: {
        windowTokens: window?.tokens ?? null,
        usedTokens:
          used?.kind === 'report'
            ? used.usedTokens
            : used?.kind === 'estimate'
              ? contextTokensFromUsage(used.usage)
              : null,
        cacheReadTokens: this.lastResponse?.cacheReadInputTokens ?? null,
        cacheWriteTokens: this.lastResponse?.cacheCreationInputTokens ?? null
      },
      spend: {
        usd: this.hasUnpricedMessage ? null : (sessionCost?.usd ?? null),
        unpricedMessages: this.hasUnpricedMessage
      }
    }
  }
}

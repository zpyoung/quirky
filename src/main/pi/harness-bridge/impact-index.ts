// Asks the code intelligence plugin for one chat: one workspace, one provider, and an index of the
// source as it is now. The plugin owns the index; nothing of it is kept here.

import { createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import type { z } from 'zod'
import type {
  ImpactStart,
  ImpactUnavailable
} from '../../../shared/harness-bridge/change-impact-contract'
import type { LanguageOverlay } from '../../../shared/plugins/language-navigation'
import type { HarnessChat } from './chat-capabilities'
import type { ModuleOutline } from './changed-contracts'
import {
  flowAnswer,
  indexStatus,
  moduleExports,
  moduleSymbols,
  refreshAnswer,
  type FlowAnswer
} from './impact-plugin-answers'
import type {
  ImpactOperation,
  ImpactProvider,
  ImpactProviderSource,
  ImpactQuery
} from './impact-provider'

/** Long enough for the refresh the plugin does in one command, short enough to answer in time. */
const REFRESH_MS = 12_000
const RETRY_MS = 250
/** Another chat's refresh of the same workspace, too many open ones, or an edit in the middle. */
const PASSING = new Set([
  'refresh_in_progress',
  'too_many_handles',
  'superseded',
  'source_changed',
  'snapshot_expired',
  'cache_changed',
  'busy'
])
const PAGES = 8

/** The plugin, its grant or its index is no longer the one the question began with. */
export class ImpactIndexGone extends Error {}

/** The whole workspace, or only the given file, with other text in some files. */
type IndexView = { within?: string; overlays?: LanguageOverlay[] }
type Refreshed =
  | { status: 'ready'; generation: string }
  | { status: 'building'; done: number; total: number }
  | ImpactUnavailable

export class ImpactIndex {
  constructor(
    private readonly source: ImpactProviderSource,
    private readonly chat: HarnessChat,
    private readonly workspaceId: string,
    readonly provider: ImpactProvider
  ) {}

  async refresh(view: IndexView, signal: AbortSignal): Promise<Refreshed> {
    const wanted = { workspaceId: this.workspaceId, ...view }
    // The same for every chat, so two of them go on with one refresh and don't end each other's.
    const operationId = `chat-${createHash('sha256').update(JSON.stringify(wanted)).digest('hex').slice(0, 40)}`
    const deadline = Date.now() + REFRESH_MS
    let progress = { done: 0, total: 0 }
    const cancel = () => {
      void this.source.call(this.chat, this.provider, 'cancel_refresh', { operationId })
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      while (Date.now() < deadline) {
        const answer = await this.read(
          'refresh_index',
          { operationId, ...wanted },
          refreshAnswer,
          signal
        )
        if (answer.status === 'ready') {
          this.checkOwn(answer.generation.source.workspaceId)
          return { status: 'ready', generation: answer.generation.id }
        }
        if (answer.status === 'building') {
          progress = answer
          continue
        }
        const reason = answer.status === 'cancelled' ? 'cancelled' : answer.reason
        if (reason !== 'cancelled' && !PASSING.has(reason)) {
          return {
            status: 'unavailable',
            reason: reason === 'peer_unsupported' ? 'peer-unsupported' : 'not-indexed',
            detail: reason
          }
        }
        await pause(RETRY_MS, undefined, { signal })
      }
      return { status: 'building', done: progress.done, total: progress.total }
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  async isCurrent(
    generation: string,
    view: Pick<IndexView, 'within'>,
    signal: AbortSignal
  ): Promise<boolean> {
    const now = await this.read(
      'index_status',
      { workspaceId: this.workspaceId, ...view },
      indexStatus,
      signal
    )
    return now.status === 'current' && now.generation?.id === generation
  }

  /** Every step of the answer, whatever number of pages the plugin sends it in. */
  async ask(
    question: ImpactQuery,
    generation: string,
    start: ImpactStart,
    signal: AbortSignal
  ): Promise<FlowAnswer> {
    const input = { index: { generationId: generation }, start }
    const page = (extra: object) => this.read(question, { ...input, ...extra }, flowAnswer, signal)
    const related = question === 'change_impact' ? { relatedTests: true } : {}
    const whole = await page(related)
    let { cursor } = whole
    for (let pages = 1; cursor !== null && pages < PAGES; pages += 1) {
      const next = await page({ ...related, cursor })
      this.checkRead(next)
      whole.steps.push(...next.steps)
      cursor = next.cursor
    }
    if (cursor !== null) {
      whole.limits.push('pages')
    }
    this.checkRead(whole)
    return whole
  }

  /** Null for a file the index doesn't have. */
  async outline(
    path: string,
    generation: string,
    signal: AbortSignal
  ): Promise<ModuleOutline | null> {
    const symbols = await this.section(path, 'symbols', generation, moduleSymbols, signal)
    const exports = await this.section(path, 'exports', generation, moduleExports, signal)
    return symbols && exports && { symbols, exports }
  }

  private async section<Item>(
    path: string,
    section: 'symbols' | 'exports',
    generationId: string,
    schema: z.ZodType<{ items: Item[]; cursor: string | null }>,
    signal: AbortSignal
  ): Promise<Item[] | null> {
    const items: Item[] = []
    let cursor: string | null = null
    do {
      const input = { generationId, path, section, ...(cursor === null ? {} : { cursor }) }
      const answer = await this.call('read_module', input, signal)
      if (answer.status === 'failed' && answer.code === 'module_not_indexed') {
        return null
      }
      const page = schema.parse(this.valueOf(answer))
      items.push(...page.items)
      cursor = page.cursor
    } while (cursor !== null)
    return items
  }

  private checkRead({ status, generation }: FlowAnswer): void {
    if (status === 'unavailable' || status === 'stale') {
      throw new ImpactIndexGone(status)
    }
    this.checkOwn(generation?.source.workspaceId)
  }

  private checkOwn(workspaceId: string | undefined): void {
    if (workspaceId !== this.workspaceId) {
      throw new Error('The plugin answered about another workspace')
    }
  }

  private async read<Answer>(
    operation: ImpactOperation,
    input: Record<string, unknown>,
    schema: z.ZodType<Answer>,
    signal: AbortSignal
  ): Promise<Answer> {
    return schema.parse(this.valueOf(await this.call(operation, input, signal)))
  }

  private valueOf(answer: Awaited<ReturnType<ImpactIndex['call']>>): unknown {
    if (answer.status === 'ok') {
      return answer.value
    }
    if (answer.status === 'gone' || answer.code === 'generation_unavailable') {
      throw new ImpactIndexGone(answer.status)
    }
    throw new Error(`The plugin answered ${answer.code}`)
  }

  private async call(
    operation: ImpactOperation,
    input: Record<string, unknown>,
    signal: AbortSignal
  ) {
    signal.throwIfAborted()
    const answer = await Promise.race([
      this.source.call(this.chat, this.provider, operation, input),
      new Promise<never>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      )
    ])
    signal.throwIfAborted()
    return answer
  }
}

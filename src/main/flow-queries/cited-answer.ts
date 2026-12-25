import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { savedIndexesAnswer } from '../behavior-review/analyzer-answers'
import {
  analyzedWorkspace,
  type AnalyzerPluginHost,
  type WorkspaceMember
} from '../behavior-review/analyzed-workspace'
import { BEHAVIOR_ANALYZER } from '../behavior-review/behavior-reviews'
import type { ProviderReader } from '../plugins/plugin-provider-read'

/** A prompt or a tool call waits for this, so it gives up early. */
const TIMEOUT_MS = 5_000
const count = z.int().nonnegative()

/** Tolerant, since the plugin is updated on its own. */
const summaryAnswer = z.object({
  ask: z.string(),
  status: z.string(),
  reason: z.string().optional(),
  text: z.string(),
  citations: z.array(
    z.object({
      id: z.string(),
      side: z.enum(['before', 'after']).optional(),
      path: z.string(),
      range: z.tuple([count, count, count, count]),
      contentDigest: z.string()
    })
  ),
  shown: count,
  total: count,
  cursor: z.string().nullable()
})

/** A capability path from one place in the code, or what a candidate changed since a baseline. */
export type FlowQuestion =
  | { ask: 'trace_flow' | 'change_impact'; start: Record<string, unknown>; depth?: number }
  | {
      ask: 'compare_behavior'
      /** A commit, or the earlier texts of a folder that someone indexed. */
      baseline: { commit: string } | 'saved-index'
      paths?: readonly string[]
    }

export type CitedAnswer =
  | ({ answered: true; projectKey: string; question: Record<string, unknown> } & Omit<
      z.infer<typeof summaryAnswer>,
      'status'
    >)
  | {
      answered: false
      reason: string
      /** For a prompt. Never a command, so that a refusal suggests no other way in. */
      text: string
    }

export type CitedRequest = {
  workspace: WorkspaceMember
  question: FlowQuestion
  maxBytes: number
  signal?: AbortSignal
  timeoutMs?: number
}

const LIMITATIONS: Record<string, string> = {
  'not-enabled': 'Code Intelligence is not enabled on this host.',
  'not-granted': 'Code Intelligence has no access to the project of this workspace.',
  remote: 'Code Intelligence cannot read a workspace on another host.',
  incompatible: 'The installed Code Intelligence cannot answer this yet.',
  'timed-out': 'Code Intelligence did not answer in time.',
  cancelled: 'The question was cancelled.',
  no_baseline: 'There is no earlier version of this workspace to compare with.'
}

export function limitation(reason: string, text?: string): CitedAnswer & { answered: false } {
  const why = LIMITATIONS[reason] ?? 'Code Intelligence could not answer.'
  return {
    answered: false,
    reason,
    text: text ?? `${why} Go on with your usual work, and do not work around this.`
  }
}

type Ask = (name: string, input: Record<string, unknown>) => Promise<unknown>

/** Only a comparison insists on a current index: an old one would leave out what the candidate did. */
async function toolQuestion(
  question: FlowQuestion,
  workspaceId: string,
  ask: Ask
): Promise<Record<string, unknown> | null> {
  if (question.ask !== 'compare_behavior') {
    return { ...question, index: { workspaceId } }
  }
  const { baseline, paths } = question
  const shared = {
    ask: question.ask,
    ...(paths && paths.length > 0 ? { paths: paths.slice(0, 100) } : {}),
    requireCurrent: true
  }
  if (baseline !== 'saved-index') {
    return {
      ...shared,
      before: { workspaceId, tree: 'base', base: baseline.commit },
      after: { workspaceId }
    }
  }
  const saved = savedIndexesAnswer.parse(await ask('saved_indexes', { workspaceId }))
  return saved.baseline && saved.current
    ? {
        ...shared,
        before: { generationId: saved.baseline.generationId },
        after: { generationId: saved.current.generationId }
      }
    : null
}

class NoProvider extends Error {}

/**
 * One bounded answer about a workspace of this host, for a prompt or a tool. It starts nothing, builds
 * no index and never throws: whatever goes wrong, the caller goes on with a limitation.
 */
export async function readCitedAnswer(
  { workspace: member, question, maxBytes, signal, timeoutMs = TIMEOUT_MS }: CitedRequest,
  plugins: AnalyzerPluginHost | null,
  reader: ProviderReader
): Promise<CitedAnswer> {
  if (!plugins) {
    return limitation('not-enabled')
  }
  const timeout = AbortSignal.timeout(timeoutMs)
  const ended = AbortSignal.any([timeout, ...(signal ? [signal] : [])])
  const over = Promise.withResolvers<never>()
  const stop = () => over.reject(new Error('ended'))
  ended.addEventListener('abort', stop, { once: true })
  if (ended.aborted) {
    stop()
  }
  over.promise.catch(() => {})
  let cancel: (() => Promise<unknown>) | null = null
  try {
    const workspace = await Promise.race([analyzedWorkspace(member, plugins), over.promise])
    if (typeof workspace === 'string') {
      return limitation(workspace)
    }
    const { projectKey } = workspace
    const ask: Ask = async (name, input) => {
      const answer = await plugins.providers.read(
        { pluginKey: BEHAVIOR_ANALYZER, projectKey, name, version: 1, input },
        reader
      )
      if (!answer.available) {
        throw new NoProvider(answer.reason === 'incompatible' ? 'incompatible' : 'not-enabled')
      }
      return answer.result
    }
    const asked = await Promise.race([
      toolQuestion(question, workspace.workspaceId, ask),
      over.promise
    ])
    if (!asked) {
      return limitation('no_baseline')
    }
    const input = { question: asked, maxBytes, requestId: randomUUID() }
    cancel = () => ask('cited_summary', { ...input, cancel: true })
    const answer = summaryAnswer.parse(
      await Promise.race([ask('cited_summary', input), over.promise])
    )
    if (Buffer.byteLength(answer.text) > maxBytes) {
      return limitation('failed')
    }
    return answer.status === 'stale' || answer.status === 'unavailable'
      ? limitation(answer.reason ?? answer.status, answer.text)
      : { answered: true, projectKey, question: asked, ...answer }
  } catch (error) {
    if (ended.aborted) {
      cancel?.().catch(() => {})
      return limitation(signal?.aborted ? 'cancelled' : 'timed-out')
    }
    if (error instanceof NoProvider) {
      return limitation(error.message)
    }
    const denied =
      error instanceof Error && ['scope_denied', 'stale_generation'].includes(error.message)
    return limitation(denied ? 'not-granted' : 'failed')
  } finally {
    ended.removeEventListener('abort', stop)
  }
}

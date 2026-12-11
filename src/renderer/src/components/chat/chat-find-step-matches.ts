import { findTextMatchRanges } from '@/lib/text-match-ranges'
import type { ChatFindStepField, ChatFindStepText } from './chat-find-step-text'

/** One match inside a step's text: which step, which field, and which match in that field. */
export type ChatFindStepHit = {
  stepKey: string
  field: ChatFindStepField
  occurrence: number
}

const hitsByStep = new WeakMap<
  ChatFindStepText,
  { query: string; hits: readonly ChatFindStepHit[] }
>()

/**
 * Every match of `query` in these steps, in step order and then field order. Matching is the
 * same case-insensitive matching the transcript's DOM search uses, so the count here is the count
 * of highlights the reader sees once the step is open. Kept per step text and query.
 */
export function chatFindStepHits(
  steps: readonly ChatFindStepText[],
  query: string
): ChatFindStepHit[] {
  const hits: ChatFindStepHit[] = []
  if (!query) {
    return hits
  }
  for (const step of steps) {
    const cached = hitsByStep.get(step)
    if (cached?.query === query) {
      hits.push(...cached.hits)
      continue
    }
    const own: ChatFindStepHit[] = []
    for (const { field, text } of step.fields) {
      const count = findTextMatchRanges(text, query).length
      for (let occurrence = 0; occurrence < count; occurrence += 1) {
        own.push({ stepKey: step.key, field, occurrence })
      }
    }
    hitsByStep.set(step, { query, hits: own })
    hits.push(...own)
  }
  return hits
}

export function sameChatFindStepHit(a: ChatFindStepHit, b: ChatFindStepHit): boolean {
  return a.stepKey === b.stepKey && a.field === b.field && a.occurrence === b.occurrence
}

/** A find match: one in the transcript's drawn text, or one in a run's step text. */
export type ChatFindEntry<Dom, Run> =
  | { kind: 'dom'; dom: Dom }
  | { kind: 'step'; run: Run; hit: ChatFindStepHit }

/**
 * One ordered list from the drawn matches and each run's step matches. A run's step matches sit
 * where the run ends, after any drawn match inside it (its summary line) and before the next
 * one, so the order and count do not depend on whether the run is open.
 */
export function mergeChatFindEntries<Dom, Run>(
  dom: readonly Dom[],
  runs: readonly { run: Run; hits: readonly ChatFindStepHit[] }[],
  domBeforeRunEnd: (dom: Dom, run: Run) => boolean
): ChatFindEntry<Dom, Run>[] {
  const entries: ChatFindEntry<Dom, Run>[] = []
  let next = 0
  for (const { run, hits } of runs) {
    while (next < dom.length && domBeforeRunEnd(dom[next], run)) {
      entries.push({ kind: 'dom', dom: dom[next] })
      next += 1
    }
    for (const hit of hits) {
      entries.push({ kind: 'step', run, hit })
    }
  }
  for (; next < dom.length; next += 1) {
    entries.push({ kind: 'dom', dom: dom[next] })
  }
  return entries
}

/** After the transcript changed: the same step hit if it survived, else the first left in its
 *  step; -1 when the step has no match any more. */
export function survivingChatFindStepHit<Dom, Run>(
  entries: readonly ChatFindEntry<Dom, Run>[],
  hit: ChatFindStepHit
): number {
  const exact = entries.findIndex(
    (entry) => entry.kind === 'step' && sameChatFindStepHit(entry.hit, hit)
  )
  if (exact !== -1) {
    return exact
  }
  return entries.findIndex((entry) => entry.kind === 'step' && entry.hit.stepKey === hit.stepKey)
}

/** The match a step lands on, wrapping at either end; from no match, the first or the last. */
export function steppedChatFindIndex(current: number, direction: 1 | -1, count: number): number {
  if (count === 0) {
    return -1
  }
  if (current < 0) {
    return direction > 0 ? 0 : count - 1
  }
  return (current + direction + count) % count
}

import { digestOf } from '../content-digest'
import { THIS_HOST, type IndexRequest } from '../refresh/index-request'
import type { IndexStatus } from '../refresh/refresh-sessions'
import type { IndexStore } from '../store/index-store'
import { FlowCancelled, type FlowBudgetOptions } from './flow-budget'
import type { FlowInput, FlowResult } from './flow-contract'
import { GenerationGone } from './indexed-modules'
import { described, lookUp, outdated, type PinnedIndex } from './pinned-index'

/** Where a question reads its index, and what says that it still may. */
export type AnswerSource = {
  store: IndexStore
  /** Compares an index with the workspace, for a caller that asks for a current one. */
  status: (request: IndexRequest) => Promise<IndexStatus>
  /** Refuses when a grant ended while the answer was put together. */
  confirm: (workspaceId: string) => Promise<void>
  budget?: FlowBudgetOptions
}

type Generation = NonNullable<FlowResult['generation']>
export type Refusal = {
  status: 'stale' | 'unavailable'
  reason: string
  generation?: Generation
}

/** The rows of one page, or null when the row the cursor continues from is gone. */
export function pageOf<Row extends { id: string }>(
  rows: readonly Row[],
  last: string | undefined,
  room: number
): { rows: Row[]; last: string | null } | null {
  const from = last === undefined ? 0 : rows.findIndex(({ id }) => id === last) + 1
  if (last !== undefined && from === 0) {
    return null
  }
  let end = from
  for (let size = 0; end < rows.length; end += 1) {
    size += Buffer.byteLength(JSON.stringify(rows[end]))
    if (size > room && end > from) {
      break
    }
  }
  return { rows: rows.slice(from, end), last: end < rows.length ? rows[end - 1]!.id : null }
}

/** Answers one question from one pinned index, or says why it can't. */
export async function answerPinned<Whole>(
  operation: string,
  projectKey: string,
  input: Pick<FlowInput, 'index' | 'requireCurrent' | 'cursor'>,
  { store, status, confirm }: AnswerSource,
  answer: (index: PinnedIndex) => Promise<Whole>
): Promise<Refusal | { whole: Whole; generation: Generation; page: string; last?: string }> {
  const { cursor, ...query } = input
  const found = lookUp(store, projectKey, input.index)
  if (!found) {
    return {
      status: 'unavailable',
      reason: 'generationId' in input.index ? 'generation_unavailable' : 'not_indexed'
    }
  }
  const { record } = found
  const generation = described(record)
  const page = digestOf([operation, record.id, query])
  const [asked = page, last] = cursor?.split('.') ?? []
  if (asked !== page) {
    return { status: 'stale', reason: 'cursor_of_another_question', generation }
  }
  const old = input.requireCurrent ? await outdated(record, projectKey, status) : null
  if (old) {
    return { ...old, generation }
  }
  let whole: Whole
  try {
    whole = await answer(found)
  } catch (error) {
    if (error instanceof GenerationGone) {
      return { status: 'unavailable', reason: 'generation_unavailable' }
    }
    if (error instanceof FlowCancelled) {
      return { status: 'unavailable', reason: 'cancelled' }
    }
    throw error
  }
  // A grant can end, or a refresh can replace the index, while the walk lets other commands run.
  await confirm(record.source.workspaceId)
  if (store.generation(THIS_HOST, projectKey, record.id)?.partition !== found.partition) {
    return { status: 'unavailable', reason: 'generation_unavailable' }
  }
  return { whole, generation, page, ...(last === undefined ? {} : { last }) }
}

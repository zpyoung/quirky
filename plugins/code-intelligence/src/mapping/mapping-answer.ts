import { questionOf, type OpenIndex } from '../flow-provider'
import { FlowBudget, FlowCancelled } from '../flow/flow-budget'
import { GenerationGone } from '../flow/indexed-modules'
import { stillPublished, type PinnedIndex } from '../flow/pinned-index'
import { EXTRACTOR_VERSION } from '../extraction/module-facts'
import type { IndexContext } from '../refresh/index-context'
import { partitionKey, THIS_HOST } from '../refresh/index-request'
import { IndexedCode } from './indexed-code'
import { ADVISORY } from './mapping-contract'
import { MappingsUnavailable, type MappingStore } from './mapping-store'

export type MappingAnswer = typeof ADVISORY & {
  status: 'ok' | 'unavailable' | 'stale' | 'refused'
  [name: string]: unknown
}

/** One question about links: who asks, and what it is answered from. */
export type MappingQuestion = {
  context: IndexContext
  open: OpenIndex
  projectKey: string
}

export function unanswered(
  status: 'unavailable' | 'stale' | 'refused',
  reason: string,
  detail: Record<string, unknown> = {}
): MappingAnswer {
  return { status, reason, ...detail, ...ADVISORY }
}

/** Errors that say nothing about what was read. The host maps them for the caller. */
const PASSED_ON = ['scope_denied', 'stale_generation'] as const

export function hostRefusal(error: unknown): string | null {
  return error instanceof Error
    ? (PASSED_ON.find((code) => error.message.includes(code)) ?? null)
    : null
}

/**
 * Runs one question and turns every failure into a fixed word. The message of a schema, a parser or
 * the database can quote a brief, a rationale or a path, so it goes no further than this.
 */
export async function answerMapping(
  context: IndexContext,
  open: OpenIndex,
  run: (question: MappingQuestion) => Promise<MappingAnswer>
): Promise<MappingAnswer> {
  const { projectKey } = questionOf(context, open)
  try {
    return await run({ context, open, projectKey })
  } catch (error) {
    const refusal = hostRefusal(error)
    if (refusal) {
      throw new Error(refusal)
    }
    return unanswered(
      'unavailable',
      error instanceof FlowCancelled
        ? 'cancelled'
        : error instanceof GenerationGone
          ? 'generation_unavailable'
          : error instanceof MappingsUnavailable
            ? 'mappings_unavailable'
            : 'mapping_failed'
    )
  }
}

/** Refuses when the grant ended while the answer was put together. */
export async function confirmWorkspace(
  { context, open }: MappingQuestion,
  workspaceId: string
): Promise<void> {
  await questionOf(context, open).index.confirm(workspaceId)
}

export function mappingsOf({ open }: MappingQuestion): MappingStore {
  if (!open.mappings) {
    throw new MappingsUnavailable()
  }
  return open.mappings
}

/** The index of a workspace, or null when it has none that can tell functions apart. */
export function indexOf(
  { open: { store }, projectKey }: MappingQuestion,
  { workspaceId, generationId }: { workspaceId: string; generationId?: string | undefined }
): PinnedIndex | null {
  const found =
    generationId === undefined
      ? store.published(partitionKey({ projectKey, workspaceId, tree: 'working', overlays: [] }))
      : store.generation(THIS_HOST, projectKey, generationId)
  const usable =
    found?.record.source.workspaceId === workspaceId &&
    found.record.extractorVersion === EXTRACTOR_VERSION
  return usable ? found : null
}

export function readCode({ open }: MappingQuestion, found: PinnedIndex): IndexedCode {
  return new IndexedCode(found, open.store, new FlowBudget(open.budget))
}

/** Whether what was read is still what the store holds, after other commands had their turn. */
export function requirePublished({ open }: MappingQuestion, found: PinnedIndex | null): void {
  if (found && !stillPublished(open.store, found)) {
    throw new GenerationGone()
  }
}

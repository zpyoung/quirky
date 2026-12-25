import { z } from 'zod'
import { answerChecks, type ComparedWith } from '../check-provider'
import {
  checkInput,
  failurePlace,
  type CheckAnswer,
  type ProposedCheck
} from '../check-proposal/check-contract'
import { digestSchema } from '../content-digest'
import { failureInput } from '../failure/failure-contract'
import { answerFailure } from '../failure-provider'
import { lookUp } from '../flow/pinned-index'
import { noteText } from '../ui/check-wording.js'
import {
  explorerCommand,
  projectKey,
  requestId,
  unavailable,
  type ExplorerCall
} from './explorer-scope'
import { storedContext } from './review-context'

const question = z.strictObject({
  projectKey,
  requestId: requestId.optional(),
  generationId: digestSchema,
  ...failurePlace
})
type Question = z.output<typeof question>

/** One page of what stops, goes on or recovers, as `analyze_failure` says it. */
export const readFailurePage = explorerCommand(
  question.extend({ cursor: failureInput.shape.cursor }),
  ({ context, index, budget, input }) => {
    const { generationId, start, target, fault, depth, cursor } = input
    return answerFailure(
      context,
      { ...index, budget },
      failureInput.parse({ index: { generationId }, start, target, fault, depth, cursor })
    )
  }
)

function checksOf(
  { context, index, budget, input }: ExplorerCall<Question>,
  comparedWith: ComparedWith | null = null
): Promise<CheckAnswer> {
  const { generationId, start, target, fault, depth } = input
  return answerChecks(
    context,
    { ...index, budget },
    checkInput.parse({ index: { generationId }, start, target, fault, depth }),
    comparedWith
  )
}

const checksQuestion = question.extend({
  /** The comparison on the screen, whose later version is the index that is asked about. */
  contextId: digestSchema.optional()
})

/** The earlier version of that comparison. Null when it isn't one of this index any more. */
function comparedIn({
  index: { store },
  input: { projectKey: project, contextId, generationId }
}: ExplorerCall<z.output<typeof checksQuestion>>): ComparedWith | null {
  const stored = contextId === undefined ? null : storedContext(store, project, contextId)
  const after = stored && lookUp(store, project, stored.index)
  return stored?.before && after?.record.id === generationId
    ? { generationId: stored.before.generationId, paths: stored.paths }
    : null
}

/** The checks a failure asks for, and which of them the user already keeps as review notes. */
export const suggestChecks = explorerCommand(checksQuestion, async (call) => {
  const comparedWith = comparedIn(call)
  const answer = {
    ...(await checksOf(call, comparedWith)),
    /** Whether `changed` is about the comparison on the screen. */
    isCompared: comparedWith !== null
  }
  const { generation, proposals } = answer
  if (!generation || proposals.length === 0) {
    return { ...answer, notes: [] }
  }
  const { notes } = await call.context.reviewNotes.status({
    projectKey: call.input.projectKey,
    workspaceId: generation.source.workspaceId,
    keys: proposals.map(({ id }) => id)
  })
  return { ...answer, notes: notes.map(({ key, state }) => ({ id: key, state })) }
})

/** The lines a note is put on, if the workspace still has them as they were indexed. */
async function placeOf(
  { context, input }: ExplorerCall<Question>,
  workspaceId: string,
  { fault }: ProposedCheck
) {
  const { path, contentDigest, range } = fault.citation
  const lines = { start: range[0], end: Math.max(range[0], range[2]) }
  const { results } = await context.fileReferences.cite({
    projectKey: input.projectKey,
    citations: [{ workspaceId, path, contentDigest, lines, revision: { tree: 'working' } }]
  })
  const [now] = results
  return now?.state === 'available'
    ? { place: { path, lines } }
    : { refused: now?.reason === 'remote' ? 'remote' : (now?.state ?? 'offline') }
}

/**
 * Puts one check among the review notes of its workspace, because the user picked it. The text comes
 * from the index and never from the panel. The user edits, sends or removes the note there.
 */
export const addCheckNote = explorerCommand(
  question.extend({ checkId: digestSchema }),
  async (call) => {
    const { context, index, input } = call
    const answer = await checksOf(call)
    const check = answer.proposals.find(({ id }) => id === input.checkId)
    const found = lookUp(index.store, input.projectKey, { generationId: input.generationId })
    if (!check || !found) {
      return unavailable(answer.reason ?? (found ? 'check_unavailable' : 'generation_unavailable'))
    }
    const { workspaceId } = found.record.source
    const { place, refused } = await placeOf(call, workspaceId, check)
    if (!place) {
      return unavailable(refused)
    }
    const { status } = await context.reviewNotes.add({
      projectKey: input.projectKey,
      workspaceId,
      key: check.id,
      ...place,
      body: noteText(check, answer.coverage)
    })
    return status === 'added' || status === 'already_added'
      ? { status: 'ok', note: status }
      : unavailable(status === 'unavailable' ? 'workspace' : status)
  }
)

import { z } from 'zod'
import { digestSchema } from '../content-digest'
import { answerMatch } from '../match-provider'
import { matchInput, MATCH_LIMITS } from '../observed-flow/match-contract'
import { observationInputs } from '../observation/observation-contract'
import { relativePath } from '../refresh/index-view'
import { explorerCommand, projectKey, requestId } from './explorer-scope'

const { approvalId, start, cursor } = matchInput.shape

/** Runs whose spans may be read now. An erased run isn't listed, so nothing can name it again. */
export const listRuns = explorerCommand(
  z.strictObject({ projectKey }),
  async ({ context, input, index }) => {
    const answer = await index.observations.status(context, input.projectKey, {})
    const approvals = answer.status === 'ok' ? answer.approvals : []
    return {
      status: 'ok',
      runs: approvals
        .filter(({ state, binding }) => binding && (state === 'active' || state === 'stopped'))
        .sort((a, b) => (b.approvedAt ?? 0) - (a.approvedAt ?? 0))
        .map((one) => ({ approvalId: one.approvalId, binding: one.binding }))
    }
  }
)

/** One page of what a run recorded beside the path from one place, as `match_observations` says it. */
export const readObservedPath = explorerCommand(
  z.strictObject({
    projectKey,
    requestId: requestId.optional(),
    generationId: digestSchema,
    approvalId,
    start,
    /** Step manifests and source maps in the workspace of the run. */
    files: z.array(relativePath).max(MATCH_LIMITS.files),
    cursor
  }),
  ({ context, index, budget, input }) => {
    const { generationId, files, approvalId: run, start: from, cursor: after } = input
    return answerMatch(
      context,
      { ...index, budget },
      matchInput.parse({
        approvalId: run,
        index: { generationId },
        start: from,
        files: files.map((path) => ({ relativePath: path })),
        cursor: after
      })
    )
  }
)

/** The spans behind one step. The run can be gone by now, so its approval is checked again. */
export const readSpanEvidence = explorerCommand(
  z.strictObject({
    projectKey,
    approvalId,
    ids: observationInputs.read_observations.shape.ids.unwrap()
  }),
  ({ input: { projectKey: project, ...asked }, index }) =>
    index.observations.read(project, observationInputs.read_observations.parse(asked))
)

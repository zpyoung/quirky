import { lookUp, outdated, type PinnedIndex } from '../flow/pinned-index'
import { questionOf } from '../flow-provider'
import {
  confirmWorkspace,
  indexOf,
  unanswered,
  type MappingAnswer,
  type MappingQuestion
} from '../mapping/mapping-answer'
import type { ObligationQuestion } from '../mapping/mapping-contract'
import { listObjectives } from '../mapping/requirement-provider'
import type { GapsInput } from './verification-contract'

export type Refused = { refusal: MappingAnswer }

/** The one objective that runs in this workspace, or a refusal that names the ones to choose from. */
export async function runningObjective(
  { context, projectKey }: MappingQuestion,
  workspaceId: string
): Promise<{ of: ObligationQuestion } | Refused> {
  const listed = await listObjectives(context, projectKey)
  if (!listed) {
    return { refusal: unanswered('unavailable', 'requirements_unavailable') }
  }
  const objectiveIds = listed.objectives
    .filter((one) => one.workspaceId === workspaceId && !one.ended && one.status === 'approved')
    .map(({ objectiveId }) => objectiveId)
  const [objectiveId, ...others] = objectiveIds
  if (objectiveId === undefined) {
    return {
      refusal: unanswered('unavailable', listed.complete ? 'no_objective' : 'limit_reached')
    }
  }
  // Part of a list can't show that no other objective runs here.
  return others.length === 0 && listed.complete
    ? { of: { objectiveId } }
    : { refusal: unanswered('refused', 'objective_needed', { objectiveIds }) }
}

/** The index to read and the one to compare it with. Neither is ever replaced by another one. */
export async function indexesOf(
  question: MappingQuestion,
  input: Pick<GapsInput, 'workspaceId' | 'generationId' | 'before' | 'requireCurrent'>
): Promise<{ found: PinnedIndex | null; before: PinnedIndex | null } | Refused> {
  const { context, open, projectKey } = question
  const { generationId, before: baseline, requireCurrent } = input
  const found = indexOf(question, input)
  if (!found && (generationId !== undefined || requireCurrent)) {
    const reason = generationId === undefined ? 'not_indexed' : 'generation_unavailable'
    return { refusal: unanswered('unavailable', reason) }
  }
  const old =
    found && requireCurrent ? await outdated(found, questionOf(context, open).index.status) : null
  if (old) {
    return { refusal: unanswered(old.status, old.reason) }
  }
  const before = baseline ? lookUp(open.store, projectKey, baseline) : null
  if (before) {
    await confirmWorkspace(question, before.record.source.workspaceId)
  }
  return { found, before }
}

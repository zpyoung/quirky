import { pageOf } from '../flow/pinned-answer'
import {
  hostRefusal,
  mappingsOf,
  unanswered,
  type MappingAnswer,
  type MappingQuestion
} from './mapping-answer'
import { MAPPING_LIMITS, type ObligationQuestion } from './mapping-contract'
import { MappingsUnavailable, type StoredMapping } from './mapping-store'
import { approvalGap, readApprovedScope, type ApprovedScope } from './requirement-provider'
import type { RequirementRow } from './requirement-rows'

export const PAGE_BYTES = 40 * 1024

/** Where the page before this one ended, and the approval it was read from. */
type PageStart = { revision: number | undefined; last: string }

export function cursorOf(cursor: string | undefined): (PageStart & { page: string }) | null {
  const [, revision, page, last] = /^(?:r(\d+)\.)?([^.]+)\.(.+)$/.exec(cursor ?? '') ?? []
  return page === undefined || last === undefined
    ? null
    : { page, last, revision: revision === undefined ? undefined : Number(revision) }
}

/** The rows of one page, or null when the row the cursor continues from is gone. */
export function pageRows<Row extends { id: string }>(
  { page, after }: { page: string; after: PageStart | null },
  rows: readonly Row[],
  revision?: number | null
): { rows: Row[]; cursor: string | null } | null {
  const from = after ? rows.findIndex(({ id }) => id === after.last) + 1 : 0
  if (after && from === 0) {
    return null
  }
  const shown = pageOf(rows.slice(from, from + MAPPING_LIMITS.page), undefined, PAGE_BYTES)!.rows
  const last = shown.at(-1)
  const more = last !== undefined && from + shown.length < rows.length
  const pinned = revision ? `r${revision}.` : ''
  return { rows: shown, cursor: more ? `${pinned}${page}.${last.id}` : null }
}

export const answerChanged = () => unanswered('stale', 'answer_changed')

export function approvalOfScope({
  revision,
  current,
  changePending,
  sourceChanged,
  complete
}: ApprovedScope) {
  return { approvalRevision: revision, current, changePending, sourceChanged, complete }
}

/** The requirements of an objective, or why nothing can be said about it yet. */
export function whenApproved(
  scope: ApprovedScope | null,
  objectiveId: string
): { scope: ApprovedScope } | { refusal: MappingAnswer } {
  const gap = approvalGap(scope)
  return scope && !gap
    ? { scope }
    : {
        refusal: unanswered('unavailable', gap ?? 'requirements_unavailable', {
          objectiveId,
          ...(scope?.unsupportedReason ? { unsupportedReason: scope.unsupportedReason } : {})
        })
      }
}

/** The rows of one requirement or scenario, or a refusal when the approval has no such thing. */
export function askedRows<Row extends Pick<RequirementRow, 'requirementId' | 'scenarioId'>>(
  all: readonly Row[],
  { objectiveId, requirementId, scenarioId }: ObligationQuestion,
  { complete }: Pick<ApprovedScope, 'complete'>
): Row[] | MappingAnswer {
  const named = all.filter(
    (row) =>
      (requirementId === undefined || row.requirementId === requirementId) &&
      (scenarioId === undefined || row.scenarioId === scenarioId)
  )
  if (named.length === 0 && (requirementId !== undefined || scenarioId !== undefined)) {
    const unknown = scenarioId === undefined ? 'requirement_unknown' : 'scenario_unknown'
    return unanswered('refused', complete ? unknown : 'limit_reached', { objectiveId })
  }
  return named
}

/** Links that can't be read must not hide what the owner approved. */
export function storedLinks(
  question: MappingQuestion,
  objectiveId: string
): StoredMapping[] | null {
  try {
    return mappingsOf(question).ofObjective(question.projectKey, objectiveId)
  } catch (error) {
    if (error instanceof MappingsUnavailable) {
      return null
    }
    throw error
  }
}

export function countsOf(rows: readonly RequirementRow[]) {
  const counts: Record<RequirementRow['status'], number> = {
    confirmed: 0,
    proposed: 0,
    unresolved: 0,
    stale: 0,
    unmapped: 0,
    unavailable: 0
  }
  let orphans = 0
  for (const { is, status } of rows) {
    if (is === 'orphan') {
      orphans += 1
    } else {
      counts[status] += 1
    }
  }
  return { ...counts, orphans }
}

/** What the owner approved, in the revision that a list began with when it has a page before. */
export async function scopeOfPage(
  { question, after }: { question: MappingQuestion; after: PageStart | null },
  objectiveId: string
): Promise<ApprovedScope | null | 'revision_gone'> {
  try {
    return await readApprovedScope(
      question.context,
      question.projectKey,
      objectiveId,
      after?.revision
    )
  } catch (error) {
    if (after?.revision !== undefined && hostRefusal(error) === null) {
      return 'revision_gone'
    }
    throw error
  }
}

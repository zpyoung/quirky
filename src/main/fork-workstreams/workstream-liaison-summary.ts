import {
  LIAISON_SUMMARY_PART_MAX,
  LIAISON_SUMMARY_VERSION_CAP,
  liaisonSummaryInputSchema
} from '../../shared/fork-workstreams/liaison-summary-schema'
import type { LiaisonSummaryVersion } from '../../shared/fork-workstreams/liaison-summary-types'
import type {
  Workstream,
  WorkstreamSummaryMarkSeenParams,
  WorkstreamSummarySetParams,
  WorkstreamSummarySetResult
} from '../../shared/fork-workstreams/workstream-types'
import { workstreamError } from './workstream-escalation-port'
import type { WorkstreamRecordBook } from './workstream-record-book'

/**
 * Stores the liaison's rewrite of the workstream summary as a new version. A rewrite whose three
 * parts equal the newest version's changes nothing and answers `stored: false`.
 * `assertCallerIsLiaison` throws when the caller is not the workstream's current liaison.
 */
export async function setLiaisonSummary(
  book: WorkstreamRecordBook,
  id: string,
  input: WorkstreamSummarySetParams,
  assertCallerIsLiaison: () => void
): Promise<WorkstreamSummarySetResult> {
  const assertLiaisonMayWrite = (): Workstream => {
    const record = book.requireActive(id)
    assertCallerIsLiaison()
    if (record.settings.liaisonEnabled !== true) {
      throw workstreamError('liaison_not_enabled', 'The workstream liaison is turned off.')
    }
    return record
  }
  assertLiaisonMayWrite()
  const parsed = liaisonSummaryInputSchema.safeParse(input)
  if (!parsed.success) {
    throw workstreamError(
      'summary_invalid',
      `The summary needs Where things stand and Next, and each part can be at most ${LIAISON_SUMMARY_PART_MAX} characters.`
    )
  }
  const parts = parsed.data
  const sameAsLatest = (versions: readonly LiaisonSummaryVersion[]): boolean => {
    const latest = versions.at(-1)
    return (
      latest !== undefined &&
      latest.whereThingsStand === parts.whereThingsStand &&
      latest.next === parts.next &&
      latest.risks === parts.risks
    )
  }
  // checks run again inside the queue because a disable, a replacement or an identical write may land first
  return book.serialize(id, async () => {
    const current = assertLiaisonMayWrite()
    const versions = current.liaisonSummaries ?? []
    if (sameAsLatest(versions)) {
      return { workstream: structuredClone(current), stored: false }
    }
    const workstream = await book.commit(id, (draft) => {
      const written: LiaisonSummaryVersion = {
        ...parts,
        version: (versions.at(-1)?.version ?? 0) + 1,
        reason: versions.length === 0 ? 'first-report' : input.reason,
        writtenAt: book.now().toISOString()
      }
      draft.liaisonSummaries = [...versions, written].slice(-LIAISON_SUMMARY_VERSION_CAP)
    })
    return { workstream, stored: true }
  })
}

/**
 * Moves the user's seen marker forward to `input.version`, capped at the newest version. The
 * marker never decreases.
 */
export async function markLiaisonSummarySeen(
  book: WorkstreamRecordBook,
  id: string,
  input: Pick<WorkstreamSummaryMarkSeenParams, 'version'>
): Promise<{ workstream: Workstream }> {
  const nextSeen = (record: Workstream): number =>
    Math.max(
      record.liaisonSummarySeenVersion ?? 0,
      Math.min(input.version, record.liaisonSummaries?.at(-1)?.version ?? 0)
    )
  const current = book.requireActive(id)
  if (nextSeen(current) === (current.liaisonSummarySeenVersion ?? 0)) {
    return { workstream: structuredClone(current) }
  }
  const workstream = await book.mutate(id, (draft) => {
    draft.liaisonSummarySeenVersion = nextSeen(draft)
  })
  return { workstream }
}

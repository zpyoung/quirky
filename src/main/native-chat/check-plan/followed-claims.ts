// Which of a chat's checklist rows go on saying what became of the claim they carry.

import type { VerificationChecklist } from '../../../shared/verification-checklist'
import type { ChecklistTurn } from './checklist-row'
import { FILES_MOVED_ON } from './workspace-check-input'

export type PublishedRow = { turn: ChecklistTurn; checklist: VerificationChecklist }

const MAX_LEFT_ROWS = 10

function hasJudgedClaim({ checklist }: PublishedRow): boolean {
  return (
    checklist.claim !== undefined &&
    !checklist.items.some(({ reason }) => reason === FILES_MOVED_ON)
  )
}

/** A replaced row's claim is followed until a later turn's own could be judged. */
export function withLeft(left: PublishedRow[], replaced: PublishedRow): PublishedRow[] {
  if (!replaced.checklist.claim) {
    return left
  }
  return hasJudgedClaim(replaced) ? [replaced] : [...left, replaced].slice(-MAX_LEFT_ROWS)
}

/** The claims whose rows still say what becomes of them. */
export function shownClaims({
  row,
  left
}: {
  row: PublishedRow | null
  left: PublishedRow[]
}): string[] {
  const shown = row ? (hasJudgedClaim(row) ? [row] : [...left, row]) : left
  return shown.flatMap(({ checklist }) => checklist.claim?.id ?? [])
}

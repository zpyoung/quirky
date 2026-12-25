import type { DiffCommentLineTarget } from './diff-comment-line-range'

export type CarriedDiffCommentDraft = { draft: DiffCommentLineTarget; body: string }

/** Unsaved text of a new note while no card shows it: its card was torn down, or its save failed. */
export class DiffCommentDraftSlot {
  pending: CarriedDiffCommentDraft | null = null
  private restoreFailedSave: ((carried: CarriedDiffCommentDraft) => boolean) | null = null

  /** The mounted diff takes a failed save directly; it returns false to leave the text pending. */
  attach(restoreFailedSave: (carried: CarriedDiffCommentDraft) => boolean): () => void {
    this.restoreFailedSave = restoreFailedSave
    return () => {
      if (this.restoreFailedSave === restoreFailedSave) {
        this.restoreFailedSave = null
      }
    }
  }

  get isIdle(): boolean {
    return this.pending === null && this.restoreFailedSave === null
  }

  returnFailedSave(carried: CarriedDiffCommentDraft): void {
    // Pending text is newer than the failed save, whose failure toast covers it.
    if (this.pending || this.restoreFailedSave?.(carried)) {
      return
    }
    this.pending = carried
  }
}

const MAX_KEPT_SLOTS = 200
const keptSlots = new Map<string, DiffCommentDraftSlot>()

/** The slot of one diff, which outlives its view: another tab can cover it while a note is unsent. */
export function keptDraftSlot(diffKey: string): DiffCommentDraftSlot {
  const existing = keptSlots.get(diffKey)
  if (existing) {
    return existing
  }
  if (keptSlots.size >= MAX_KEPT_SLOTS) {
    const idle = [...keptSlots].find(([, slot]) => slot.isIdle)
    if (idle) {
      keptSlots.delete(idle[0])
    }
  }
  const created = new DiffCommentDraftSlot()
  keptSlots.set(diffKey, created)
  return created
}

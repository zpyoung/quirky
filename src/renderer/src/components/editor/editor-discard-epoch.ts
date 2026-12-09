// Keyed by buffer record. Dirty state can be republished after a discard, so saves compare this.
const epochs = new Map<string, number>()
// Why one counter for all records: a forgotten record that comes back never repeats an epoch.
let lastEpoch = 0

export function editorDiscardEpoch(recordId: string): number {
  return epochs.get(recordId) ?? 0
}

/** "Don't Save": every save requested before this writes nothing. */
export function bumpEditorDiscardEpoch(recordId: string): void {
  lastEpoch += 1
  epochs.set(recordId, lastEpoch)
}

/** Records that have been discarded at least once and are still remembered. */
export function discardedEditorRecordIds(): string[] {
  return [...epochs.keys()]
}

/**
 * Forget a dropped record's epoch. Only safe once nothing captured it: no open view of the
 * record and no queued or running save, or a pending save could read the reset epoch as current.
 */
export function forgetEditorDiscardEpoch(recordId: string): void {
  epochs.delete(recordId)
}

/** Thrown before sending a save that a discard voided while it waited on the host. */
export class EditorSaveDiscardedError extends Error {
  constructor() {
    super('The edits were discarded before the save was sent.')
  }
}

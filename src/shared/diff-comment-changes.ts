import type { DiffComment } from './diff-comment-types'

export type DiffCommentDeliverySnapshot = Pick<
  DiffComment,
  'body' | 'filePath' | 'id' | 'lineNumber' | 'selectedText' | 'source' | 'startLine'
>

export function diffCommentMatchesDelivery(
  comment: DiffComment,
  snapshot: DiffCommentDeliverySnapshot
): boolean {
  return (
    comment.id === snapshot.id &&
    comment.body === snapshot.body &&
    comment.filePath === snapshot.filePath &&
    comment.lineNumber === snapshot.lineNumber &&
    comment.startLine === snapshot.startLine &&
    comment.selectedText === snapshot.selectedText &&
    comment.source === snapshot.source
  )
}

export type DiffCommentChanges = {
  upsert: DiffComment[]
  remove: string[]
  removeDelivered?: DiffCommentDeliverySnapshot[]
}

export function diffCommentChangesBetween(
  baseline: readonly DiffComment[] | undefined,
  requested: readonly DiffComment[] | undefined,
  unresolved?: ReadonlySet<string>
): DiffCommentChanges {
  if (baseline === requested && !unresolved?.size) {
    return { upsert: [], remove: [] }
  }
  const remaining = new Map<string, DiffComment>()
  for (const note of baseline ?? []) {
    remaining.set(note.id, note)
  }
  const upsert: DiffComment[] = []
  const remove = new Set(unresolved)
  for (const note of requested ?? []) {
    if (remaining.get(note.id) !== note || unresolved?.has(note.id)) {
      upsert.push(note)
    }
    remaining.delete(note.id)
    remove.delete(note.id)
  }
  for (const id of remaining.keys()) {
    remove.add(id)
  }
  return { upsert, remove: [...remove] }
}

export function applyDiffCommentChanges(
  current: readonly DiffComment[] | undefined,
  changes: DiffCommentChanges
): DiffComment[] {
  const notes = new Map<string, DiffComment>()
  for (const note of current ?? []) {
    notes.set(note.id, note)
  }
  for (const note of changes.upsert) {
    notes.set(note.id, note)
  }
  for (const id of changes.remove) {
    notes.delete(id)
  }
  for (const snapshot of changes.removeDelivered ?? []) {
    const note = notes.get(snapshot.id)
    if (note && diffCommentMatchesDelivery(note, snapshot)) {
      notes.delete(snapshot.id)
    }
  }
  return [...notes.values()]
}

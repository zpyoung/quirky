import { useSyncExternalStore } from 'react'

/** `side` says which file `line` counts in: 'old' only for a removed line, 'new' for added and context lines. */
export type TurnLineComment = {
  id: string
  path: string
  line: number
  side: 'old' | 'new'
  text: string
}

/** Where a comment is still being written. */
export type TurnLineDraft = Omit<TurnLineComment, 'id' | 'text'>

const EMPTY: readonly TurnLineComment[] = []
const comments = new Map<string, readonly TurnLineComment[]>()
const NO_DRAFTS: readonly TurnLineDraft[] = []
const drafts = new Map<string, readonly TurnLineDraft[]>()
// Apart from the places, so typing redraws the forms and not the diffs around them.
const draftTexts = new Map<string, string>()
const listeners = new Set<() => void>()

/** Comments live only as long as the app session; the key is the chat session plus the turn. */
export function turnCommentKey(sessionId: string, turnId: string): string {
  return `${sessionId}\u0000${turnId}`
}

function publish(key: string, next: readonly TurnLineComment[]): void {
  if (next.length === 0) {
    comments.delete(key)
  } else {
    comments.set(key, next)
  }
  notify()
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function isDraftFor(draft: TurnLineDraft, { path, side, line }: TurnLineDraft): boolean {
  return draft.path === path && draft.side === side && draft.line === line
}

const draftTextKey = (key: string, { path, side, line }: TurnLineDraft): string =>
  JSON.stringify([key, path, side, line])

/** Starts a comment on a line. One already being written there keeps its text. */
export function openTurnDraft(key: string, place: TurnLineDraft): void {
  const open = readTurnDrafts(key)
  if (!open.some((draft) => isDraftFor(draft, place))) {
    drafts.set(key, [...open, place])
    notify()
  }
}

/** Keeps what was typed, so every form for the line has it, also one that comes back on screen. */
export function keepTurnDraftText(key: string, place: TurnLineDraft, text: string): void {
  draftTexts.set(draftTextKey(key, place), text)
  notify()
}

export function closeTurnDraft(key: string, place: TurnLineDraft): void {
  draftTexts.delete(draftTextKey(key, place))
  const left = readTurnDrafts(key).filter((draft) => !isDraftFor(draft, place))
  if (left.length > 0) {
    drafts.set(key, left)
  } else {
    drafts.delete(key)
  }
  notify()
}

export function readTurnDrafts(key: string): readonly TurnLineDraft[] {
  return drafts.get(key) ?? NO_DRAFTS
}

export function useTurnDrafts(key: string): readonly TurnLineDraft[] {
  return useSyncExternalStore(subscribe, () => readTurnDrafts(key))
}

export function useTurnDraftText(key: string, place: TurnLineDraft): string {
  return useSyncExternalStore(subscribe, () => draftTexts.get(draftTextKey(key, place)) ?? '')
}

export function addTurnComment(key: string, comment: Omit<TurnLineComment, 'id'>): void {
  const id = `${comment.path}:${comment.side}:${comment.line}:${(comments.get(key)?.length ?? 0) + Date.now()}`
  publish(key, [...(comments.get(key) ?? EMPTY), { ...comment, id }])
}

export function removeTurnComment(key: string, id: string): void {
  publish(
    key,
    (comments.get(key) ?? EMPTY).filter((comment) => comment.id !== id)
  )
}

export function clearTurnComments(key: string): void {
  publish(key, EMPTY)
}

export function readTurnComments(key: string): readonly TurnLineComment[] {
  return comments.get(key) ?? EMPTY
}

export function useTurnComments(key: string): readonly TurnLineComment[] {
  return useSyncExternalStore(subscribe, () => readTurnComments(key))
}

/** One message for the agent: a `path:line — comment` line per note, in the order they were made; a removed line is suffixed ` (removed)`. */
export function composeCommentsMessage(notes: readonly TurnLineComment[]): string {
  return notes
    .map(
      (note) =>
        `${note.path}:${note.line}${note.side === 'old' ? ' (removed)' : ''} — ${note.text.trim()}`
    )
    .join('\n')
}

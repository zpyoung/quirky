// Decides whether calls of Pi's edit tools, and nothing else, made a file what it is now.

import { applyEditOperation, type EditOperation } from './edit-operation'

/** What a file held; null while there was none. */
export type FileContents = Buffer | null

export type ObservedEdit = {
  id: string
  /** Null when Pi's own report of the call can't be read. */
  operation: EditOperation | null
  /** Pi said it failed or was stopped, or never said how it ended. It may still have written. */
  mayHaveFailed: boolean
  before: FileContents
  after: FileContents
}

export type EditStep = { id: string; before: FileContents; after: Buffer }

/** Orders to try grow fast, and Pi runs edits of one message one after another anyway. */
const MOST_OVERLAPPING = 4

export function sameContents(a: FileContents, b: FileContents): boolean {
  return a === null || b === null ? a === b : a.equals(b)
}

const isAmong = (states: readonly FileContents[], contents: FileContents): boolean =>
  states.some((state) => sameContents(state, contents))

/** Whether `seen` is from the middle of a step. Some builds empty the file before they write it, and
 *  others write over it and cut off the rest last. */
function isHalfWritten({ before, after }: EditStep, seen: Buffer): boolean {
  if (after.subarray(0, seen.length).equals(seen)) {
    return true
  }
  if (before?.length !== seen.length) {
    return false
  }
  const written = seen.findIndex((byte, at) => byte !== after[at])
  return written === -1 || seen.subarray(written).equals(before.subarray(written))
}

/** Whether each call saw the file as it was before its own step, and then after it. */
function fits(steps: readonly EditStep[], edits: readonly ObservedEdit[], first: FileContents) {
  const states = [first, ...steps.map(({ after }) => after)]
  return edits.every(({ id, before, after }) => {
    const at = steps.findIndex((step) => step.id === id)
    return at === -1
      ? isAmong(states, before) && isAmong(states, after)
      : isAmong(states.slice(0, at + 1), before) && isAmong(states.slice(at + 1), after)
  })
}

/**
 * The steps that lead from `first` to `last`, each one call applied exactly. `seen` is what else was
 * read from the file meanwhile, and all of it has to be one of those steps.
 */
export function explainEdits({
  edits,
  first,
  last,
  seen
}: {
  edits: readonly ObservedEdit[]
  first: FileContents
  last: FileContents
  seen: readonly FileContents[]
}): { steps: EditStep[] } | { reason: 'unexplained' | 'other-writer' | 'unclear-request' } {
  if (sameContents(first, last) && edits.every(({ mayHaveFailed }) => mayHaveFailed)) {
    return { steps: [] }
  }
  if (edits.some(({ operation }) => operation === null)) {
    return { reason: 'unclear-request' }
  }
  if (edits.length > MOST_OVERLAPPING) {
    return { reason: 'unexplained' }
  }
  let isOtherwiseExplained = false
  const search = (state: FileContents, done: EditStep[]): EditStep[] | null => {
    const left = edits.filter(({ id }) => !done.some((step) => step.id === id))
    if (
      left.every(({ mayHaveFailed }) => mayHaveFailed) &&
      sameContents(state, last) &&
      fits(done, edits, first)
    ) {
      const states = [first, ...done.map(({ after }) => after)]
      const isExpected = (contents: FileContents) =>
        isAmong(states, contents) ||
        (contents !== null && done.some((step) => isHalfWritten(step, contents)))
      if (seen.every(isExpected)) {
        return done
      }
      isOtherwiseExplained = true
    }
    for (const { id, operation } of left) {
      const after = operation && applyEditOperation(operation, state)
      const found = after && search(after, [...done, { id, before: state, after }])
      if (found) {
        return found
      }
    }
    return null
  }
  const steps = search(first, [])
  if (!steps) {
    return { reason: isOtherwiseExplained ? 'other-writer' : 'unexplained' }
  }
  return { steps: steps.filter(({ before, after }) => !sameContents(before, after)) }
}

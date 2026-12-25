import { textOf } from './item-wording.js'

/** The item of a path that stands for code: the last one, or the only answer of a contract. */
export function codeItemOf(path) {
  const answers = (path.at(-1)?.children ?? []).filter(({ kind }) => kind === 'handler')
  return (
    path.findLast(({ kind }) => ['handler', 'place', 'step', 'change'].includes(kind)) ??
    (answers.length === 1 ? answers[0] : null)
  )
}

/**
 * The code that the user selected, as a question about its links and as what a link can point at.
 * Null when no code is selected. A file on its own can be asked about and not linked.
 */
export function selectedCode(path, t) {
  const item = codeItemOf(path)
  if (!item) {
    return null
  }
  const { name } = textOf(item, t)
  if (item.kind === 'step') {
    // A step is known by its ID only in a flow that starts where it was found.
    const { parent } = item
    const { start } = parent.kind === 'path' ? parent.parent : parent
    const of = { start, stepId: item.step.id }
    return { name, of, target: { kind: 'step', ...of } }
  }
  if (item.kind === 'change') {
    const { path: file, symbol, was, whole, start, after } = item.change
    return {
      name: symbol ?? file,
      // A link can still name the place where the code was before it moved or went.
      of: { path: file, ...(symbol ? { symbol } : {}), was, whole },
      target: start ? { kind: 'range', ...start } : null,
      isGone: after === null
    }
  }
  const { path: file, symbol } = item.start ?? {}
  return file
    ? {
        name,
        of: { path: file, ...(symbol ? { symbol } : {}) },
        target: symbol ? { kind: 'range', path: file, symbol } : null
      }
    : null
}

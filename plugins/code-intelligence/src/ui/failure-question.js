import { textOf } from './item-wording.js'

const MIN_DEPTH = 4
const MAX_DEPTH = 12

/** The call that leads from one place to the next, as the index cites it. */
function callOf({ citations }) {
  const site = citations.find(({ role }) => role === 'site')
  return site ? { path: site.path, range: site.range, contentDigest: site.contentDigest } : null
}

/**
 * What to ask when an item of the tree fails, from the path above it. A step on the way down fails
 * for the place the path starts at. On the way up it is the caller that sees the failure.
 */
export function failureQuestion(path, t) {
  const at = path.findLastIndex(({ kind }) => ['handler', 'place', 'step'].includes(kind))
  // A contract fails where it is answered, and only one answer leaves nothing to choose.
  const answers = (path.at(-1)?.children ?? []).filter(({ kind }) => kind === 'handler')
  const item = at === -1 && answers.length === 1 ? answers[0] : path[at]
  if (!item) {
    return null
  }
  const { name } = textOf(item, t)
  if (item.kind !== 'step') {
    // A contract that nothing answers has no place in the code to ask about.
    return item.start?.symbol
      ? { name, start: item.start, target: item.start, depth: MIN_DEPTH }
      : null
  }
  const steps = path.slice(0, at + 1).filter(({ kind }) => kind === 'step')
  const { site } = item.step
  const place = site?.symbol ? { path: site.path, symbol: site.symbol } : null
  if (item.direction === 'used_by') {
    const above = path.slice(0, at).findLast(({ start }) => start)
    return place && above
      ? { name, start: place, target: callOf(item.step) ?? above.start, depth: MIN_DEPTH }
      : null
  }
  const from = path.slice(0, at).find(({ kind }) => kind === 'handler' || kind === 'place')
  const target = callOf(item.step) ?? place
  return from && target
    ? {
        name,
        start: from.start,
        target,
        depth: Math.min(MAX_DEPTH, Math.max(MIN_DEPTH, steps.length))
      }
    : null
}

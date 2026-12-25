import { canonicalJson } from './canonical-json.js'

export const receipt = (status, id, reason = null) => ({ status, id, reason })

/** When, where and how an event was seen can differ between deliveries of one fact. */
export function trajectoryFact({
  source: _source,
  observedAt: _observedAt,
  provenance: _provenance,
  ...fact
}) {
  return canonicalJson(fact)
}

export function eventPosition({ id, scope, source }) {
  return {
    id,
    project: scope.project,
    host: scope.host,
    source: source.id,
    epoch: source.epoch,
    sequence: source.sequence
  }
}

export function createSequenceLedger(limit) {
  const streams = new Map()
  let ranges = 0
  let untracked = 0
  return {
    see({ project, host, source, epoch, sequence }) {
      if (typeof sequence !== 'number') {
        return
      }
      const key = JSON.stringify([project, host, source, epoch])
      const seen = streams.get(key)?.seen ?? []
      let at = seen.length
      while (at > 0 && seen[at - 1][0] > sequence) {
        at -= 1
      }
      const before = seen[at - 1]
      const after = seen[at]
      if (before && before[1] >= sequence) {
        return
      }
      const joinsBefore = before?.[1] === sequence - 1
      const joinsAfter = after?.[0] === sequence + 1
      if (joinsBefore && joinsAfter) {
        before[1] = after[1]
        seen.splice(at, 1)
        ranges -= 1
      } else if (joinsBefore) {
        before[1] = sequence
      } else if (joinsAfter) {
        after[0] = sequence
      } else if (ranges >= limit) {
        untracked += 1
      } else {
        seen.splice(at, 0, [sequence, sequence])
        streams.set(key, { project, host, source, epoch, seen })
        ranges += 1
      }
    },
    untracked: () => untracked,
    missing: () =>
      [...streams.values()].flatMap(({ seen, ...stream }) =>
        seen.flatMap(([from], index) => {
          const next = index === 0 ? 1 : seen[index - 1][1] + 1
          return from > next ? [{ ...stream, from: next, to: from - 1 }] : []
        })
      )
  }
}

/** The receipt for `event` when `current` is the revision already held, or null when there is none. */
export function settleDelivery(current, event) {
  if (!current || event.revision > current.revision) {
    return receipt(current ? 'revised' : 'accepted', event.id)
  }
  if (event.revision < current.revision) {
    return receipt('superseded', event.id)
  }
  return trajectoryFact(event) === trajectoryFact(current)
    ? receipt('duplicate', event.id)
    : receipt('rejected', event.id, 'revision_conflict')
}

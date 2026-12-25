import { chooseAttemptPairs, diffAnswer } from '../workload-answers.mjs'
import { projectAnswers } from './observed-answers.mjs'
import { traceShape } from './observed-trace-shape.mjs'

/** Low enough for FAB-65's fingerprints, whose 7% made the chats fit once less into the size limit. */
const LARGE_SIZE_CHANGE = 0.05
const PAIRS_COMPARED = 8

const sum = (rows) =>
  rows.reduce((total, row) => {
    for (const [name, value] of Object.entries(row)) {
      total[name] = (total[name] ?? 0) + (Array.isArray(value) ? value.length : value)
    }
    return total
  }, {})

/** What a capture must keep for the comparison to stay true. Fingerprints are counted, not kept. */
export function pinsOf(project, heldBytes) {
  const { events, matches, costs } = projectAnswers(project)
  return {
    ...traceShape(project),
    answers: {
      ...Object.fromEntries(Object.entries(matches).map(([name, found]) => [name, found.length])),
      ...sum(chooseAttemptPairs(events, PAIRS_COMPARED).map((pair) => diffAnswer(events, pair))),
      costRows: costs.length,
      ...sum(costs.map(({ session: _session, model: _model, currency: _currency, ...own }) => own))
    },
    bytes: { events: Buffer.byteLength(JSON.stringify(events)), held: heldBytes }
  }
}

const chatCounts = (chat) =>
  chat
    ? {
        events: chat.events,
        attempts: chat.attempts,
        ...chat.kinds,
        ...Object.fromEntries(
          Object.entries(chat.fingerprints).map(([name, count]) => [`${name} fingerprint`, count])
        )
      }
    : {}

function countChanges(place, pinned, captured) {
  return [...new Set([...Object.keys(pinned), ...Object.keys(captured)])].flatMap((name) => {
    const [before, after] = [pinned[name] ?? 0, captured[name] ?? 0]
    return before === after ? [] : [`${place}: ${after} ${name}, pinned ${before}`]
  })
}

function sizeChanges(place, pinned, captured) {
  return Object.entries(pinned).flatMap(([name, before]) => {
    const change = captured[name] / before - 1
    return Math.abs(change) <= LARGE_SIZE_CHANGE
      ? []
      : [
          `${place}: ${captured[name]} ${name} bytes, pinned ${before}, ${(change * 100).toFixed(1)}%`
        ]
  })
}

/** Every way in which a capture no longer is what the pinned corpus stands for. */
export function pinDrift(pinned, captured) {
  if (pinned.length !== captured.length) {
    return [`${captured.length} projects, pinned ${pinned.length}`]
  }
  return pinned.flatMap((project, index) => {
    const now = captured[index]
    const place = project.workspaceKind
    const chats = Math.max(project.chats.length, now.chats.length)
    return [
      ...Array.from({ length: chats }, (_, at) => {
        const [before, after] = [project.chats[at], now.chats[at]]
        return countChanges(
          `${place}, chat ${(before ?? after).name}`,
          chatCounts(before),
          chatCounts(after)
        )
      }).flat(),
      ...countChanges(`${place}, answers`, project.answers, now.answers),
      ...sizeChanges(place, project.bytes, now.bytes)
    ]
  })
}

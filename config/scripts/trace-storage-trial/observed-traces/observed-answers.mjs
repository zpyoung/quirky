import { answersFor } from '../trial-expectations.mjs'
import { costAnswer } from '../workload-answers.mjs'
import { observedPatterns } from './observed-patterns.mjs'
import { readObservedPart, scopeOf } from './observed-corpus.mjs'
import { storedEvents } from './observed-trace-shape.mjs'

/** The reference's answers for each project of one part, from the events alone. */
export function observedAnswers(part) {
  const { projects } = readObservedPart(part)
  return projects.map(({ workspaceKind, chats, batches }) => {
    const events = storedEvents(batches)
    const [{ matches }] = answersFor([events], [], {
      scopes: [scopeOf(batches)],
      patterns: observedPatterns
    })
    return { workspaceKind, chats, events, matches, costs: costAnswer(events) }
  })
}

/** What the chat scripts made happen, counted again from the reference's answers. */
export function countAnswers({ events, matches, costs }) {
  const total = (name) => costs.reduce((sum, row) => sum + row[name], 0)
  return {
    toolCalls: new Set(events.flatMap(({ type, call }) => (type === 'tool' ? [call] : []))).size,
    failedCall: matches.failedCall.length,
    retriedToSuccess: matches.retriedToSuccess.length,
    repeatedFailure: matches.repeatedFailure.length,
    recoveredEdit: matches.recoveredEdit.length,
    forks: events.filter(({ origin }) => origin?.kind === 'fork').length,
    outputTokens: total('outputTokens')
  }
}

export function plantedCounts({ chats }, names) {
  return Object.fromEntries(
    names.map((name) => [name, chats.reduce((sum, { planted }) => sum + (planted[name] ?? 0), 0)])
  )
}

/** The match IDs that a store must find, as they are committed. */
export const expectedMatches = (part) =>
  observedAnswers(part).map(({ workspaceKind, matches }) => ({
    workspaceKind,
    matches: Object.fromEntries(
      Object.entries(matches).map(([name, found]) => [
        name,
        found.map(({ nodes, attempt }) => (nodes.length > 0 ? nodes : [attempt]))
      ])
    )
  }))

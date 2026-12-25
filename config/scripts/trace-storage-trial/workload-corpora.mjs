import {
  projectTrajectory,
  TRAJECTORY_BATCH_LIMIT
} from '../../../src/packages/plugin-sdk/trajectory.js'
import { describeCorpus } from './corpus-distributions.mjs'
import { observedPatterns } from './observed-traces/observed-patterns.mjs'
import {
  readObservedPart,
  repeatSessions,
  scopeOf,
  twinProject
} from './observed-traces/observed-corpus.mjs'
import { createTrialCorpus, TRIAL_PATTERNS, TRIAL_SCOPES } from './trial-corpus.mjs'
import { answersDuringWrites, batchesOf, referenceFor } from './trial-expectations.mjs'
import {
  chooseAttemptPairs,
  chooseSessions,
  costAnswer,
  diffAnswer,
  sessionAnswer
} from './workload-answers.mjs'
import { historyOf, namesOf } from './workload-problems.mjs'

/** Takes a delivery of each project in turn, as when a chat runs in every one of them. */
function takeTurns(projects) {
  const length = Math.max(...projects.map((batches) => batches.length))
  return Array.from({ length }, (_, index) =>
    projects.flatMap((batches) => (batches[index] ? [batches[index]] : []))
  ).flat()
}

/** The first deliveries go in as one import, and the last ones as they came from a running chat. */
function splitDeliveries(batches, liveDeliveries) {
  const live = Math.min(liveDeliveries, Math.floor(batches.length / 2))
  return {
    imported: batchesOf(batches.slice(0, -live).flat()),
    live: batches.slice(-live).flatMap((batch) => batchesOf(batch))
  }
}

/** The synthetic deliveries cut into batches of the sizes that the real chats sent. */
function cutLike(sizes, deliveries) {
  const batches = []
  for (let at = 0, index = 0; at < deliveries.length; index += 1) {
    const size = Math.min(sizes[index % sizes.length], TRAJECTORY_BATCH_LIMIT)
    batches.push(deliveries.slice(at, at + size))
    at += size
  }
  return batches
}

const SETS = {
  /** FAB-177's generated corpus, unchanged. */
  synthetic({ projects }) {
    const sizes = projects.flatMap(({ batches }) => batches.map((batch) => batch.length))
    return {
      batches: cutLike(sizes, createTrialCorpus().deliveries),
      scopes: TRIAL_SCOPES,
      patterns: () => TRIAL_PATTERNS
    }
  },
  /** The held-out chats, as they were captured. */
  observed: ({ projects }) => observedSet(projects.map(({ batches }) => batches)),
  /** One project at Observe's default size limit, and a second one that reuses every identifier. */
  observedAtLimit({ projects }, { defaultLimitBytes }) {
    const [first, second] = projects
    const copies = Math.max(Math.floor(defaultLimitBytes / first.heldBytes), 1)
    return observedSet([
      Array.from({ length: copies }, (_, copy) => repeatSessions(first.batches, copy)).flat(),
      second.batches,
      twinProject(second.batches)
    ])
  }
}

const observedSet = (projects) => ({
  batches: takeTurns(projects),
  scopes: projects.map(scopeOf),
  patterns: observedPatterns
})

export const WORKLOAD_SETS = Object.keys(SETS)

/** One corpus with every question asked of it and the portable answer to each. */
export async function openWorkloadSet(name, { sampling, limits, readEvery, part = 'heldOut' }) {
  const { batches, scopes, patterns } = SETS[name](readObservedPart(part), limits)
  const { imported, live } = splitDeliveries(batches, sampling.liveDeliveries)
  const deliveries = [...imported, ...live].flat()
  const { receipts, coverage, answers } = await referenceFor(deliveries, { scopes, patterns })
  const [{ scope: readScope, events: readEvents }] = answers
  const [searchName, pattern] = Object.entries(patterns(readEvents))[0]
  return {
    name,
    imported,
    live,
    /** A person searches the first project's history while the chats go on. */
    searchWhileWriting: {
      name: searchName,
      pattern,
      accepted: await answersDuringWrites({ imported, live, scope: readScope, pattern, readEvery })
    },
    statuses: receipts.map(({ status }) => status),
    held: coverage.held,
    deliveryBytes: deliveries.reduce(
      (sum, delivery) => sum + Buffer.byteLength(JSON.stringify(delivery)),
      0
    ),
    distribution: describeCorpus(
      answers.flatMap(({ events }) => events),
      batches.map((batch) => batch.length)
    ),
    projects: answers.map(({ scope, events, matches }) => ({
      scope,
      names: namesOf(events, projectTrajectory(events)),
      history: historyOf(events),
      kept: Math.ceil(events.length * (1 - sampling.expiredShare)),
      patterns: patterns(events),
      matches,
      sessions: chooseSessions(events, sampling.sessions).map((session) => ({
        session,
        answer: sessionAnswer(events, session)
      })),
      pairs: chooseAttemptPairs(events, sampling.attemptPairs).map((pair) => ({
        pair,
        answer: diffAnswer(events, pair)
      })),
      costs: costAnswer(events)
    }))
  }
}

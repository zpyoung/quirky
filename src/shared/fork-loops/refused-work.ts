import {
  loopReasonText,
  refusalOf,
  withReasonText,
  type LoopReason,
  type ReasonTextOf
} from './loop-reason-text'
import { raceBudgetProblem, raceRefusalText, type RaceRefusal } from './loop-race-eligibility'

/** Work that a budget didn't let a loop start. */
export type RefusedWork =
  | { kind: 'next-attempt' }
  | { kind: 'race'; workers: number }
  | { kind: 'another-agent' }
  /** One of the budget's own kinds of work, such as `referee`. */
  | { kind: 'call'; call: string }

const REFUSED =
  /^refused (?:(the next attempt)|(another agent)|a race of (\d+) workers|a ([\w-]+)): ([\w-]+)(?: \(([\w-]+)\))?$/

// a race asks for all its workers at once, so what refuses it may still have room for other work
const RACE_ROOM = [
  'iterations-limit',
  'concurrency-limit',
  'limit-reached',
  'final-check-reserve'
] as const

function refusedWorkOf(detail: string): {
  work: RefusedWork
  race: RaceRefusal | null
  reasons: LoopReason[]
} | null {
  const match = REFUSED.exec(detail)
  if (!match) {
    return null
  }
  const [, attempt, agent, workers, call = '', reason = '', more] = match
  return {
    work: attempt
      ? { kind: 'next-attempt' }
      : agent
        ? { kind: 'another-agent' }
        : workers
          ? { kind: 'race', workers: Number(workers) }
          : { kind: 'call', call },
    race: workers ? raceBudgetProblem(RACE_ROOM.find((code) => code === reason) ?? null) : null,
    reasons: [reason, ...(more === undefined ? [] : [more])].map(refusalOf)
  }
}

/** What a refusal in the spending history was about and why, without the word "refused" itself. */
export function refusedWorkText(
  detail: string,
  {
    workOf,
    raceOf,
    reasonOf
  }: {
    workOf: (work: RefusedWork) => string
    raceOf: (refusal: RaceRefusal) => string
    reasonOf: ReasonTextOf
  }
): string {
  const refused = refusedWorkOf(detail)
  if (!refused) {
    return withReasonText(detail.replace(/^refused /, ''), reasonOf)
  }
  if (refused.race) {
    return `${workOf(refused.work)} · ${raceOf(refused.race)}`
  }
  // a pause can carry a detail that says the same as its reason
  return [workOf(refused.work), ...new Set(refused.reasons.map(reasonOf))].join(' · ')
}

/** For the CLI; the UI translates its own. */
export function formatRefusedWork(detail: string, nameOfWork: (kind: string) => string): string {
  return refusedWorkText(detail, {
    reasonOf: loopReasonText,
    raceOf: raceRefusalText,
    workOf: (work) => {
      switch (work.kind) {
        case 'next-attempt':
          return 'the next attempt'
        case 'race':
          return `a race of ${work.workers} workers`
        case 'another-agent':
          return 'another agent'
        case 'call':
          return nameOfWork(work.call)
      }
    }
  })
}

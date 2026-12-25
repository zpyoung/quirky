import { median, nearestRank, round } from './trial-decision.mjs'

const COMPARED = ['local-only', 'exporting']

/** Each arm against the disabled one of the same round, by the committed rule. */
export function judgeObserve(runs, rules) {
  const { addedTurnMs, lostEvents, rounds } = rules
  const of = (arm) => runs.filter((run) => run.arm === arm)
  const medianTurn = (run) => median(run.turnMs)
  const added = (arm) =>
    of(arm).flatMap((run) => {
      const base = of('disabled').find((other) => other.round === run.round)
      return base ? [round(medianTurn(run) - medianTurn(base))] : []
    })
  const failures = []
  const arms = Object.fromEntries(
    rules.arms.map((arm) => {
      const own = of(arm)
      const lost = own.reduce(
        (sum, run) =>
          sum +
          ['refused', 'removed', 'missing'].reduce(
            (count, name) => count + (run.lost?.[name] ?? 0),
            0
          ) +
          (run.exported?.refused ?? 0) +
          (run.exported?.unsent ?? 0),
        0
      )
      const addedByRound = arm === 'disabled' ? [] : added(arm)
      const addedMs = arm === 'disabled' ? 0 : round(median(addedByRound))
      if (own.length < rounds) {
        failures.push(`${arm} finished ${own.length} of ${rounds} rounds.`)
      }
      if (lost > lostEvents) {
        failures.push(`${arm} lost ${lost} events.`)
      }
      if (COMPARED.includes(arm) && addedMs > addedTurnMs) {
        failures.push(`${arm} adds ${addedMs} ms to a turn, over ${addedTurnMs}.`)
      }
      const turns = own.flatMap(({ turnMs }) => turnMs)
      return [
        arm,
        {
          turnP50Ms: nearestRank(turns, 0.5),
          turnP95Ms: nearestRank(turns, 0.95),
          addedMs,
          addedByRound,
          lost
        }
      ]
    })
  )
  return { arms, failures }
}

import type { Known, TrajectoryBody } from '@quirky/plugin-sdk/trajectory'
import { amount, matching, member } from './pi-event-values'

type Usage = Pick<
  Extract<TrajectoryBody, { type: 'usage' }>,
  'model' | 'charge' | 'tokens' | 'cost'
>

const MODEL = /^[A-Za-z0-9][A-Za-z0-9:._/@[\]-]{0,127}$/
const PROVIDER = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
const MICROS_PER_DOLLAR = 1_000_000

function read(message: object) {
  const usage = member(message, 'usage')
  const tokens = (name: string) => {
    const found = amount(member(usage, name))
    return found === undefined ? undefined : Math.round(found)
  }
  return {
    fresh: tokens('input'),
    cacheRead: tokens('cacheRead'),
    cacheWrite: tokens('cacheWrite'),
    output: tokens('output'),
    reasoning: tokens('reasoning'),
    cost: amount(member(member(usage, 'cost'), 'total')),
    priced: member(member(usage, 'cost'), 'totalFromProvider') === true
  }
}

/** Changes when what Pi knows about a request's usage does. */
export function usageIdentity(message: object): string {
  return JSON.stringify(Object.values(read(message)))
}

/** Pi counts cached input apart from `input`, and shows zeros for what it doesn't know. */
export function piRequestUsage(message: object, stage: 'streaming' | 'finished'): Usage {
  const { fresh, cacheRead, cacheWrite, output, reasoning, cost, priced } = read(message)
  const unknown = { unknown: stage === 'finished' ? 'not_reported' : 'request_in_progress' }
  const spent = (fresh ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0) + (output ?? 0) > 0
  const known = (count: number | undefined): Known<number> =>
    spent && count !== undefined ? count : unknown
  const id = matching(member(message, 'model'), MODEL)
  return {
    model: id
      ? {
          id,
          provider: matching(member(message, 'provider'), PROVIDER) ?? { unknown: 'not_reported' }
        }
      : { unknown: 'not_reported' },
    charge: spent ? 'new' : unknown,
    tokens: {
      input: known(fresh === undefined ? undefined : fresh + (cacheRead ?? 0) + (cacheWrite ?? 0)),
      output: known(output),
      cacheRead: known(cacheRead),
      cacheWrite: known(cacheWrite),
      reasoning: known(reasoning)
    },
    // Pi shows no price as zero, which isn't the same as free.
    cost:
      cost !== undefined && cost > 0
        ? {
            currency: 'USD',
            micros: String(Math.round(cost * MICROS_PER_DOLLAR)),
            // The rest is still to come, so nobody may read this as all it cost.
            quality: stage === 'streaming' ? 'partial' : priced ? 'reported' : 'estimated'
          }
        : unknown
  }
}

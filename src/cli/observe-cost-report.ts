import type { Known, TrajectoryModel } from '../packages/plugin-sdk/trajectory'
import type {
  TraceActor,
  TraceCacheChange,
  TraceCostReport,
  TracePriceSum,
  TraceReadSum,
  TraceRequest,
  TraceSpend,
  TraceTokenSum
} from '../shared/trace-cost'
import { traceAmount } from '../shared/trace-cost'
import { formatLost } from './observe-lost-events'

const CHANGES: Record<TraceCacheChange, string> = {
  model: 'the model changed',
  tool_order: 'the tools were in another order',
  tools: 'the tools changed',
  system_time: 'only a date or time in the system prompt changed',
  system: 'the system prompt changed',
  pins: 'the pinned context or project knowledge changed',
  compaction: 'the chat was compacted',
  conversation: 'earlier messages changed'
}

const counted = (count: number, one: string, more = `${one}s`): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : more}`

const tokens = (count: number | null): string =>
  count === null ? 'unknown' : counted(count, 'token')

function tokenSum({ tokens: known, unknownRequests }: TraceTokenSum): string {
  const lacking =
    known !== null && unknownRequests > 0
      ? `, and ${counted(unknownRequests, 'request')} didn’t report all of it`
      : ''
  return `${tokens(known)}${lacking}`
}

function money({ currency, micros, basis, requests }: TracePriceSum): string {
  const source =
    basis.kind === 'charge'
      ? 'charged by the provider'
      : `estimated from ${basis.table.name}${typeof basis.table.version === 'string' ? ` ${basis.table.version}` : ''}`
  return `${traceAmount({ currency, micros })} ${source}, ${counted(requests, 'request')}`
}

function pricesOf({ prices, unpriced }: TraceSpend): string[] {
  return [
    ...prices.map(money),
    ...(unpriced.requests > 0
      ? [
          `no price for ${counted(unpriced.requests, 'request')}, ${unpriced.tokens === null ? 'tokens unknown' : tokens(unpriced.tokens)}`
        ]
      : [])
  ]
}

const share = (ratio: Known<number>): string =>
  typeof ratio === 'number' ? `${(ratio * 100).toFixed(1)}% of input` : 'unknown share of input'

const modelName = (model: Known<TrajectoryModel>): string =>
  !('id' in model)
    ? 'unknown model'
    : model.id.startsWith('fp:')
      ? 'a model with a private name'
      : model.id

const actorName = (actor: TraceActor): string =>
  actor.kind === 'main' ? 'the chats' : `child ${actor.number}`

const leastTokens = ({ tokens: known, unknownRequests }: TraceTokenSum): string =>
  `${known !== null && unknownRequests > 0 ? 'at least ' : ''}${tokens(known)}`

const group = (name: string, spend: TraceSpend): string =>
  `  ${name}: ${counted(spend.requests, 'request')}, input ${leastTokens(spend.tokens.input)}, output ${leastTokens(spend.tokens.output)}; ${pricesOf(spend).join('; ')}`

const reads = ({ reads: count, tokens: size, unknownSize }: TraceReadSum): string =>
  `${count.toLocaleString('en-US')}, about ${tokens(size)}${unknownSize > 0 ? ` (${unknownSize} of unknown size)` : ''}`

function place({ turn, actor, after }: TraceRequest): string {
  const where = [
    ...(typeof turn === 'number' ? [`turn ${turn}`] : []),
    ...(actor.kind === 'child' ? [actorName(actor)] : [])
  ]
  const work = after.map(
    ({ kind, name, count }) => `${name ?? (kind === 'tool' ? 'a private tool' : kind)} ×${count}`
  )
  return `${where.join(', ') || 'outside a turn'}${work.length > 0 ? `, after ${work.join(', ')}` : ''}`
}

function increaseLines({ largestIncreases }: TraceCostReport): string[] {
  return largestIncreases.length > 0
    ? [
        'Largest increases in input over the request before',
        ...largestIncreases.map(
          (request) =>
            `  ${tokens(typeof request.inputGrowth === 'number' ? request.inputGrowth : null)}: ${place(request)}`
        )
      ]
    : []
}

const changeWords = (change: Known<TraceCacheChange>): string =>
  typeof change === 'string'
    ? CHANGES[change]
    : change.unknown === 'same_start'
      ? 'unknown, nothing recorded had changed'
      : 'unknown, what changed was not recorded'

function lossLine(request: TraceRequest): string[] {
  const { cache } = request
  return cache.state === 'lost'
    ? [`    ${tokens(cache.lost)}, ${place(request)}: ${changeWords(cache.explanation)}`]
    : []
}

function cacheLines({ cache, recentLosses }: TraceCostReport): string[] {
  const unknown =
    cache.unknown > 0 ? [`  not comparable, because a count is missing: ${cache.unknown}`] : []
  return [
    'Lost cache reads (a change that coincides with a loss is not proof of its cause)',
    `  ${cache.losses} of ${counted(cache.compared, 'compared request')} read less than the one before left there, ${tokens(cache.lostTokens)} in all`,
    ...cache.explanations.map(
      ({ change, losses, lostTokens }) =>
        `  ${counted(losses, 'time')}, ${tokens(lostTokens)}: ${change === null ? 'unknown' : CHANGES[change]}`
    ),
    ...(recentLosses.length > 0 ? ['  newest:', ...recentLosses.flatMap(lossLine)] : []),
    ...unknown
  ]
}

function readLines({ repeatedReads: found }: TraceCostReport): string[] {
  const others = [
    ['the file had changed', found.revised],
    ['the first copy was gone after a compaction', found.afterCompaction],
    ['the first copy had been shortened or left out', found.afterEviction],
    ['the repeat was shortened or left out itself', found.leftOut],
    ['shortened output that was read back', found.recalled]
  ] as const
  return [
    `Repeated file reads (rule ${found.rule}, an estimate and not a saving)`,
    `  same text again while the first copy was still there: ${reads(found.avoidable)}`,
    ...others.flatMap(([why, sum]) => (sum.reads > 0 ? [`  ${why}: ${reads(sum)}`] : [])),
    ...(found.notRecorded > 0 ? [`  reads without a recorded content: ${found.notRecorded}`] : [])
  ]
}

export function formatCostReport(scope: string, report: TraceCostReport): string {
  const { total } = report
  const heading = `${scope}  collection ${report.collection}`
  const lost = formatLost(report.coverage)
  const gaps = [
    ...(report.childrenNotReported > 0
      ? [`${counted(report.childrenNotReported, 'child', 'children')} didn’t report any usage`]
      : []),
    ...(report.turnsPartlyCollected > 0
      ? [
          `the rest of ${counted(report.turnsPartlyCollected, 'turn', 'turns')} collected only in part`
        ]
      : []),
    ...(lost ? [`events the history lacks: ${lost}`] : [])
  ]
  const missing = gaps.length > 0 ? [`Not in these sums: ${gaps.join('; ')}.`] : []
  if (total.requests === 0) {
    return [heading, 'No model requests.', ...missing].join('\n')
  }
  return [
    heading,
    `  requests     ${total.requests}`,
    `  input        ${tokenSum(total.tokens.input)}`,
    `  cache read   ${tokenSum(total.tokens.cacheRead)}, ${share(total.cacheReadRatio)}`,
    `  cache write  ${tokenSum(total.tokens.cacheWrite)}`,
    `  output       ${tokenSum(total.tokens.output)}`,
    ...pricesOf(total).map((line) => `  cost         ${line}`),
    'By model',
    ...report.byModel.map(({ model, spend }) => group(modelName(model), spend)),
    'By actor',
    ...report.byActor.map(({ actor, spend }) => group(actorName(actor), spend)),
    ...increaseLines(report),
    ...cacheLines(report),
    ...readLines(report),
    ...missing
  ].join('\n')
}

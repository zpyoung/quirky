import { translate } from '@/i18n/i18n'
import type { Known } from '../../../../../packages/plugin-sdk/trajectory'
import type {
  TraceCacheChange,
  TraceOperation,
  TracePriceBasis,
  TraceRequest,
  TraceSpend,
  TraceTokenSum
} from '../../../../../shared/trace-cost'

export function tokenCount({ tokens }: TraceTokenSum): string {
  return tokens === null
    ? translate('components.chat.context.cost.unknown', 'Unknown')
    : translate('components.chat.context.cost.tokens', '{{number}} tokens', {
        number: tokens.toLocaleString()
      })
}

export function cacheReadWords({ tokens, cacheReadRatio }: TraceSpend): string {
  const { tokens: read } = tokens.cacheRead
  return read === null || typeof cacheReadRatio !== 'number'
    ? tokenCount(tokens.cacheRead)
    : translate(
        'components.chat.context.cost.tokensShare',
        '{{number}} tokens, {{share}}% of input',
        {
          number: read.toLocaleString(),
          share: Math.round(cacheReadRatio * 100)
        }
      )
}

export function basisWords(basis: TracePriceBasis): string {
  return basis.kind === 'charge'
    ? translate('components.chat.context.cost.charged', 'Charged by the provider')
    : translate('components.chat.context.cost.estimated', 'Estimate from {{table}}', {
        table: [basis.table.name, basis.table.version]
          .filter((part) => typeof part === 'string')
          .join(' ')
      })
}

export function unpricedWords({ requests, tokens }: TraceSpend['unpriced']): string {
  return tokens === null
    ? translate('components.chat.context.cost.unpricedUnknown', '{{requests}}, tokens unknown', {
        requests: requests.toLocaleString()
      })
    : translate('components.chat.context.cost.unpricedTokens', '{{requests}}, {{number}} tokens', {
        requests: requests.toLocaleString(),
        number: tokens.toLocaleString()
      })
}

function operationName({ kind, name }: TraceOperation): string {
  switch (kind) {
    case 'tool':
      return name ?? translate('components.chat.context.cost.workTool', 'another tool')
    case 'child':
      return translate('components.chat.context.cost.workChild', 'child agent')
    case 'compaction':
      return translate('components.chat.context.cost.workCompaction', 'compaction')
  }
}

/** Where a request stood and what had run since the one before. */
export function placeWords({ turn, actor, after }: TraceRequest): string {
  const parts = [
    ...(typeof turn === 'number'
      ? [translate('components.chat.context.cost.turn', 'Turn {{number}}', { number: turn })]
      : []),
    ...(actor.kind === 'child'
      ? [
          translate('components.chat.context.cost.child', 'Child agent {{number}}', {
            number: actor.number
          })
        ]
      : []),
    ...(after.length > 0
      ? [
          translate('components.chat.context.cost.after', 'after {{work}}', {
            work: after.map((one) => `${operationName(one)} ×${one.count}`).join(', ')
          })
        ]
      : [])
  ]
  return parts.join(' · ')
}

export function changeWords(change: Known<TraceCacheChange>): string {
  if (typeof change !== 'string') {
    return change.unknown === 'same_start'
      ? translate(
          'components.chat.context.cost.changeUnknown',
          'Unknown: nothing Quirky recorded had changed'
        )
      : translate(
          'components.chat.context.cost.changeNotRecorded',
          'Unknown: Quirky didn’t record what changed'
        )
  }
  switch (change) {
    case 'model':
      return translate('components.chat.context.cost.changeModel', 'The model changed')
    case 'tool_order':
      return translate(
        'components.chat.context.cost.changeToolOrder',
        'The same tools were in another order'
      )
    case 'tools':
      return translate('components.chat.context.cost.changeTools', 'The tools changed')
    case 'system_time':
      return translate(
        'components.chat.context.cost.changeSystemTime',
        'Only a date or time in the instructions changed'
      )
    case 'system':
      return translate('components.chat.context.cost.changeSystem', 'The instructions changed')
    case 'pins':
      return translate(
        'components.chat.context.cost.changePins',
        'The pinned context or project knowledge changed'
      )
    case 'compaction':
      return translate('components.chat.context.cost.changeCompaction', 'The chat was compacted')
    case 'conversation':
      return translate(
        'components.chat.context.cost.changeConversation',
        'Earlier messages changed'
      )
  }
}

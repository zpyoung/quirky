import type { TraceCostAnswer } from '../../shared/trace-cost'
import type {
  TraceExport,
  TraceObservationScope,
  TraceObservationStatus
} from '../../shared/trace-observation'
import { PI_BOLT_AGENT_ID } from '../../shared/plugins/pi-bolt-agent-id'
import type { CommandHandler, HandlerContext } from '../dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../flags'
import { printResult } from '../format'
import { formatLost } from '../observe-lost-events'
import { formatCostReport } from '../observe-cost-report'
import { resolveProjectIdSelector } from '../project-selector'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime-client'

/** What a person calls the one agent that sends events today. */
const PI_BOLT = 'pi-bolt'
const MEBIBYTE = 1024 * 1024

type HistoryPage =
  | {
      status: 'page'
      events: { id: string }[]
      contexts?: Contexts
      cursor: string
      more: boolean
      /** `missing` is absent from an older host. */
      coverage: { refused: number; removed: number; missing?: number }
    }
  | { status: 'reset'; reason: string }

/** What a request had in its context, by event ID. Absent from an older host. */
type Contexts = Record<string, unknown>

async function callObserve<TResult>(
  client: HandlerContext['client'],
  method: 'enable' | 'status' | 'read' | 'cost' | 'stop' | 'erase',
  params: Record<string, unknown>
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(`traceObservation.${method}`, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        method === 'cost'
          ? 'This Quirky host can’t report costs yet. Update Quirky on that host.'
          : 'This Quirky host does not support Observe yet. Update Quirky on that host.'
      )
    }
    throw error
  }
}

async function projectKey(client: HandlerContext['client'], selector: string): Promise<string> {
  return /^(project|folder):/.test(selector)
    ? selector
    : `project:${await resolveProjectIdSelector(client, selector)}`
}

async function scopeParams({
  flags,
  client
}: HandlerContext): Promise<{ project: string; agent: string }> {
  const agent = getOptionalStringFlag(flags, 'agent') ?? PI_BOLT
  return {
    project: await projectKey(client, getRequiredStringFlag(flags, 'project')),
    agent: agent === PI_BOLT ? PI_BOLT_AGENT_ID : agent
  }
}

const agentName = (agent: string): string => (agent === PI_BOLT_AGENT_ID ? PI_BOLT : agent)

const megabytes = (bytes: number): string => `${(bytes / MEBIBYTE).toFixed(1)} MB`

function formatExport(copy: TraceExport): string {
  const problem = copy.lastFailure
    ? `; ${copy.lastFailure}${copy.retryAt ? `, next try ${copy.retryAt}` : ''}`
    : ''
  const lost = [
    ...(copy.refused ? [`${copy.refused} spans refused by it`] : []),
    ...(copy.unsent ? [`${copy.unsent} events never sent`] : [])
  ]
  return [
    `  exports to  ${copy.store}: ${copy.delivered} events sent, ${copy.waiting} waiting${problem}`,
    ...(lost.length ? [`              missing there: ${lost.join(', ')}`] : [])
  ].join('\n')
}

function formatScope(scope: TraceObservationScope): string {
  const stored = scope.stored
    ? `${scope.stored.events} events, ${megabytes(scope.stored.bytes)}`
    : 'event storage is offline'
  const lost = scope.lost ? formatLost(scope.lost) : null
  const lines = [
    `${scope.project}  ${agentName(scope.agent)}  ${scope.state}`,
    `  stored      ${stored} (limit ${scope.limits.maxAgeDays} days, ${megabytes(scope.limits.maxBytes)})`,
    ...(lost ? [`  lost        ${lost}`] : []),
    ...(scope.workspaces ? [`  workspaces  ${scope.workspaces.join(', ')}`] : []),
    ...(scope.branches ? [`  branches    ${scope.branches.join(', ')}`] : []),
    ...(scope.holdouts.length ? [`  held out    ${scope.holdouts.join(', ')}`] : []),
    ...(scope.exports?.map(formatExport) ??
      (scope.exportTo.length ? [`  exports to  ${scope.exportTo.join(', ')}`] : [])),
    ...scope.collections.map(
      ({ id, openedAt, closedAt }) => `  collection  ${id}  ${openedAt} to ${closedAt ?? 'now'}`
    )
  ]
  for (const deletion of scope.deletions) {
    lines.push(`  deletion    ${deletion.status}, requested ${deletion.requestedAt}`)
    for (const store of deletion.stores) {
      lines.push(
        store.acknowledgedAt
          ? `    ${store.id}  confirmed ${store.acknowledgedAt}${store.keepsDeletedBytes ? '; its files keep the deleted bytes' : ''}`
          : `    ${store.id}  waiting (${store.lastFailure ?? 'not asked yet'}, ${store.attempts} attempts)`
      )
    }
  }
  return lines.join('\n')
}

function formatHistory(page: HistoryPage): string {
  if (page.status === 'reset') {
    return 'That cursor is no longer valid. Start again without --cursor.'
  }
  const lost = formatLost(page.coverage)
  return [
    ...page.events.map((event) => JSON.stringify({ ...event, context: page.contexts?.[event.id] })),
    ...(page.events.length ? [] : ['No events.']),
    ...(lost ? [`Not shown: ${lost}.`] : []),
    ...(page.more ? [`More: --cursor ${page.cursor}`] : [])
  ].join('\n')
}

export const OBSERVE_HANDLERS: Record<string, CommandHandler> = {
  'observe enable': async (context) => {
    const { flags, client, json } = context
    const maxAgeDays = getOptionalPositiveIntegerFlag(flags, 'max-days')
    const maxMegabytes = getOptionalPositiveIntegerFlag(flags, 'max-mb')
    const workspaces = getRepeatedStringFlag(flags, 'workspace')
    const branches = getRepeatedStringFlag(flags, 'branch')
    const result = await callObserve<TraceObservationScope>(client, 'enable', {
      ...(await scopeParams(context)),
      ...(workspaces.length ? { workspaces } : {}),
      ...(branches.length ? { branches } : {}),
      holdouts: getRepeatedStringFlag(flags, 'hold-out'),
      exportTo: getRepeatedStringFlag(flags, 'export-to'),
      ...(maxAgeDays === undefined ? {} : { maxAgeDays }),
      ...(maxMegabytes === undefined ? {} : { maxBytes: maxMegabytes * MEBIBYTE })
    })
    printResult(result, json, formatScope)
  },
  'observe status': async ({ flags, client, json }) => {
    const selector = getOptionalStringFlag(flags, 'project')
    const result = await callObserve<TraceObservationStatus>(
      client,
      'status',
      selector === undefined ? {} : { project: await projectKey(client, selector) }
    )
    printResult(result, json, ({ scopes }) =>
      scopes.length ? scopes.map(formatScope).join('\n\n') : 'Observe is off.'
    )
  },
  'observe history': async (context) => {
    const { flags, client, json } = context
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const query = ['collection', 'run', 'cursor'].flatMap((name) => {
      const value = getOptionalStringFlag(flags, name)
      return value === undefined ? [] : [[name, value]]
    })
    const result = await callObserve<HistoryPage>(client, 'read', {
      ...(await scopeParams(context)),
      ...Object.fromEntries(query),
      ...(limit === undefined ? {} : { limit })
    })
    printResult(result, json, formatHistory)
  },
  'observe cost': async (context) => {
    const params = await scopeParams(context)
    const collection = getOptionalStringFlag(context.flags, 'collection')
    const result = await callObserve<TraceCostAnswer>(context.client, 'cost', {
      ...params,
      ...(collection === undefined ? {} : { collection })
    })
    printResult(result, context.json, (answer) =>
      answer.status === 'report'
        ? formatCostReport(`${params.project}  ${agentName(params.agent)}`, answer.report)
        : `Observe has no history here (${answer.reason}).`
    )
  },
  'observe stop': async (context) => {
    const params = await scopeParams(context)
    const result = await callObserve<TraceObservationScope>(context.client, 'stop', params)
    printResult(result, context.json, formatScope)
  },
  'observe erase': async (context) => {
    const params = await scopeParams(context)
    if (!context.flags.has('yes')) {
      throw new RuntimeClientError(
        'needs_confirmation',
        `Add --yes to delete the trace history of ${params.project} for ${agentName(params.agent)}, here and in every store that got it. This can’t be undone.`
      )
    }
    const result = await callObserve<TraceObservationScope>(context.client, 'erase', params)
    printResult(result, context.json, formatScope)
  }
}

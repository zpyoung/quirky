import type { TraceCostAnswer } from '../../shared/trace-cost'
import type {
  TraceExport,
  TraceObservationScope,
  TraceObservationStatus,
  TraceRetentionControlStanding
} from '../../shared/trace-observation'
import { PI_BOLT_AGENT_ID } from '../../shared/plugins/pi-bolt-agent-id'
import type { CommandHandler, HandlerContext } from '../dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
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
      events: { id: string; scope?: { branch?: unknown; session?: unknown } }[]
      contexts?: Contexts
      cursor: string
      more: boolean
      /** `missing` is absent from an older host. */
      coverage: { refused: number; removed: number; missing?: number }
    }
  | { status: 'reset'; reason: string }

/** What a request had in its context, by event ID. Absent from an older host. */
type Contexts = Record<string, unknown>

const PINS_UNSUPPORTED =
  'This Quirky host can’t pin or deny outputs yet. Update Quirky on that host.'

/** What came after the first Observe, so a host without it can still collect. */
const LATER_METHOD_UNSUPPORTED = {
  cost: 'This Quirky host can’t report costs yet. Update Quirky on that host.',
  retentionControl: PINS_UNSUPPORTED,
  setRetentionControl: PINS_UNSUPPORTED,
  clearRetentionControl: PINS_UNSUPPORTED
}
type LaterMethod = keyof typeof LATER_METHOD_UNSUPPORTED

const isLaterMethod = (method: string): method is LaterMethod =>
  Object.hasOwn(LATER_METHOD_UNSUPPORTED, method)

async function callObserve<TResult>(
  client: HandlerContext['client'],
  method: 'enable' | 'status' | 'read' | 'stop' | 'erase' | LaterMethod,
  params: Record<string, unknown>
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(`traceObservation.${method}`, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        isLaterMethod(method)
          ? LATER_METHOD_UNSUPPORTED[method]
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function requiredRevision(flags: HandlerContext['flags']): number {
  const revision = getOptionalNonNegativeIntegerFlag(flags, 'revision')
  if (revision === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Name the revision you saw with --revision. Inspect first with observe retention-inspect.'
    )
  }
  return revision
}

type RetentionOutputRow = {
  output: string
  kinds: string[]
  revision: string | null
  characters: number | null
  branch: string | null
  session: string | null
}

/** Merges one stored page into the eligible rows: handles only, never event text. */
function retentionOutputs(page: HistoryPage, rows: Map<string, RetentionOutputRow>): void {
  if (page.status === 'reset') {
    return
  }
  const rowOf = (output: string | null): RetentionOutputRow | null => {
    if (output === null) {
      return null
    }
    const existing = rows.get(output)
    if (existing) {
      return existing
    }
    const created: RetentionOutputRow = {
      output,
      kinds: [],
      revision: null,
      characters: null,
      branch: null,
      session: null
    }
    rows.set(output, created)
    return created
  }
  for (const event of page.events) {
    const scope = isRecord(event) && isRecord(event.scope) ? event.scope : null
    const branch = stringOf(scope?.branch)
    const session = stringOf(scope?.session)
    const context = page.contexts ? page.contexts[event.id] : undefined
    if (!isRecord(context)) {
      continue
    }
    const result = isRecord(context.result) ? context.result : null
    if (result) {
      const row = rowOf(stringOf(result.output))
      if (row) {
        const kind = stringOf(result.kind)
        if (kind && !row.kinds.includes(kind)) {
          row.kinds.push(kind)
        }
        row.revision ??= stringOf(result.revision)
        row.characters ??= typeof result.characters === 'number' ? result.characters : null
        row.branch ??= branch
        row.session ??= session
      }
    }
    const request = isRecord(context.request) ? context.request : null
    const evicted = request && Array.isArray(request.evicted) ? request.evicted : []
    for (const output of evicted) {
      const row = rowOf(stringOf(output))
      if (row) {
        if (!row.kinds.includes('evicted')) {
          row.kinds.push('evicted')
        }
        row.branch ??= branch
        row.session ??= session
      }
    }
  }
}

type RetentionListResult = {
  outputs: RetentionOutputRow[]
  cursor: string | null
  more: boolean
  coverage: { refused: number; removed: number; missing?: number }
}

function formatRetentionOutputs(rows: RetentionOutputRow[]): string {
  if (!rows.length) {
    return 'No tool outputs in this page. Widen with --limit or name --collection.'
  }
  return [
    ...rows.map(
      (row) =>
        `${row.output}  ${row.kinds.join(',') || '?'}  rev ${row.revision ?? '?'}${row.characters === null ? '' : `  ${row.characters} chars`}  branch ${row.branch ?? '?'}  session ${row.session ?? '?'}`
    ),
    'Name one with --pin or --deny in observe retention-set; session and branch handles copy into --session and --branch.'
  ].join('\n')
}

function formatRetentionList(result: RetentionListResult): string {
  const lost = formatLost(result.coverage)
  return [
    formatRetentionOutputs(result.outputs),
    ...(lost ? [`Not shown: ${lost}.`] : []),
    ...(result.more ? [`More: --cursor ${result.cursor}`] : [])
  ].join('\n')
}

function formatRetentionStanding(standing: TraceRetentionControlStanding): string {
  if (standing === null) {
    return 'No retention control recorded. The first --revision is 0.'
  }
  return [
    `revision  ${standing.revision} (${standing.active ? 'active' : 'cleared'})`,
    `branch    ${standing.branch}`,
    `session   ${standing.session ?? 'whole collection'}`,
    `attested  ${new Date(standing.asOfMs).toISOString()}`,
    `pinned    ${standing.pinnedOutputs.length ? standing.pinnedOutputs.join(', ') : 'none recorded'}`,
    `denied    ${standing.deniedOutputs.length ? standing.deniedOutputs.join(', ') : 'none recorded'}`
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
  },
  'observe retention-list': async (context) => {
    const params = await scopeParams(context)
    const collection = getOptionalStringFlag(context.flags, 'collection')
    const limit = getOptionalPositiveIntegerFlag(context.flags, 'limit')
    const cursor = getOptionalStringFlag(context.flags, 'cursor')
    const result = await callObserve<HistoryPage>(context.client, 'read', {
      ...params,
      ...(collection === undefined ? {} : { collection }),
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor })
    })
    if (result.result.status === 'reset') {
      throw new RuntimeClientError(
        'invalid_argument',
        'That cursor is no longer valid. Start again without --cursor.'
      )
    }
    const rows = new Map<string, RetentionOutputRow>()
    retentionOutputs(result.result, rows)
    const projected: RetentionListResult = {
      outputs: [...rows.values()],
      cursor: result.result.cursor,
      more: result.result.more,
      coverage: result.result.coverage
    }
    printResult({ ...result, result: projected }, context.json, formatRetentionList)
  },
  'observe retention-inspect': async (context) => {
    const params = await scopeParams(context)
    const collection = getOptionalStringFlag(context.flags, 'collection')
    const session = getOptionalStringFlag(context.flags, 'session')
    const result = await callObserve<TraceRetentionControlStanding>(
      context.client,
      'retentionControl',
      {
        ...params,
        ...(collection === undefined ? {} : { collection }),
        ...(session === undefined ? {} : { session })
      }
    )
    printResult(result, context.json, formatRetentionStanding)
  },
  'observe retention-set': async (context) => {
    const params = await scopeParams(context)
    const collection = getOptionalStringFlag(context.flags, 'collection')
    const session = getOptionalStringFlag(context.flags, 'session')
    const result = await callObserve<TraceRetentionControlStanding>(
      context.client,
      'setRetentionControl',
      {
        ...params,
        ...(collection === undefined ? {} : { collection }),
        ...(session === undefined ? {} : { session }),
        branch: getRequiredStringFlag(context.flags, 'branch'),
        pinnedOutputs: getRepeatedStringFlag(context.flags, 'pin'),
        deniedOutputs: getRepeatedStringFlag(context.flags, 'deny'),
        expectedRevision: requiredRevision(context.flags)
      }
    )
    printResult(result, context.json, formatRetentionStanding)
  },
  'observe retention-clear': async (context) => {
    const params = await scopeParams(context)
    const collection = getOptionalStringFlag(context.flags, 'collection')
    const session = getOptionalStringFlag(context.flags, 'session')
    const result = await callObserve<TraceRetentionControlStanding>(
      context.client,
      'clearRetentionControl',
      {
        ...params,
        ...(collection === undefined ? {} : { collection }),
        ...(session === undefined ? {} : { session }),
        expectedRevision: requiredRevision(context.flags)
      }
    )
    printResult(result, context.json, formatRetentionStanding)
  }
}

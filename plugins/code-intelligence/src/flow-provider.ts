import type { ProjectCatalog } from '@quirky/plugin-sdk'
import { flowInput, impactInput, type FlowInput, type FlowResult } from './flow/flow-contract'
import type { FlowBudgetOptions } from './flow/flow-budget'
import { readFlow, type FlowOperation } from './flow/flow-queries'
import type { Observations } from './observation/observations'
import type { MappingStore } from './mapping/mapping-store'
import { approvalOf } from './project-approval'
import type { IndexContext } from './refresh/index-context'
import type { IndexRequest } from './refresh/index-request'
import type { RefreshSessions } from './refresh/refresh-sessions'
import type { Approval, IndexStore } from './store/index-store'

export type OpenIndex = {
  store: IndexStore
  sessions: RefreshSessions
  /** Recorded spans, with an approval, a retention and a file of their own. */
  observations: Observations
  /** Links from approved scenarios to code. Null when their file can't be read or is newer. */
  mappings: MappingStore | null
  /** Limits for one question, and the signal that ends it with the plugin. */
  budget?: FlowBudgetOptions
}

/** Removes what a withdrawn grant no longer covers, and says what the others do. */
export function purgeUngranted(
  { store, observations, mappings }: Pick<OpenIndex, 'store' | 'observations' | 'mappings'>,
  catalog: ProjectCatalog
): Approval {
  const approval = approvalOf(catalog)
  store.purge(approval)
  observations.purge(approval)
  // A detached project keeps its decisions. Nobody sees them until it is attached again.
  mappings?.purge(catalog.approved)
  return approval
}

const CONSUMERS: ReadonlySet<string> = new Set([
  'plugin',
  'desktop',
  'local-cli',
  'paired-device',
  'avatar'
])

/** The one project a caller may ask about. */
export function projectOf({ invocation }: IndexContext): string {
  const [projectKey, ...others] = invocation?.projectKeys ?? []
  if (!invocation || !CONSUMERS.has(invocation.kind) || !projectKey || others.length > 0) {
    throw new Error('scope_denied')
  }
  return projectKey
}

/** What every question asks of the index around it, for whoever the host let ask. */
export function questionOf(context: IndexContext, open: OpenIndex) {
  const { store, sessions, budget } = open
  const projectKey = projectOf(context)
  return {
    projectKey,
    index: {
      store,
      budget,
      status: (request: IndexRequest) => sessions.status(context, request),
      async confirm(workspaceId: string) {
        const catalog = await context.projects.catalog()
        if (!approvalOf(catalog).get(projectKey)?.has(workspaceId)) {
          purgeUngranted(open, catalog)
          throw new Error('scope_denied')
        }
      }
    }
  }
}

/** Opens the index for a scoped request. The host has checked the consumer, version and grant. */
export async function grantedIndex(
  context: IndexContext,
  open: () => Promise<OpenIndex>
): Promise<OpenIndex> {
  const projectKey = projectOf(context)
  const catalog = await context.projects.catalog()
  const index = await open()
  // Before the check, so a call that comes too late still removes what it can't read any more.
  if (!purgeUngranted(index, catalog).has(projectKey)) {
    throw new Error('scope_denied')
  }
  return index
}

export async function answerFlow(
  operation: FlowOperation,
  context: IndexContext,
  open: OpenIndex,
  input: FlowInput
): Promise<FlowResult> {
  const { projectKey, index } = questionOf(context, open)
  return readFlow(operation, projectKey, input, index)
}

export async function provideFlow(
  operation: FlowOperation,
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<FlowResult> {
  projectOf(context)
  const input = (operation === 'change_impact' ? impactInput : flowInput).safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  return answerFlow(operation, context, await grantedIndex(context, open), input.data)
}

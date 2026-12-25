import { flowInput, impactInput, type FlowInput, type FlowResult } from './flow/flow-contract'
import type { FlowBudgetOptions } from './flow/flow-budget'
import { readFlow, type FlowOperation } from './flow/flow-queries'
import { approvalOf } from './project-approval'
import type { IndexContext } from './refresh/index-context'
import type { RefreshSessions } from './refresh/refresh-sessions'
import type { IndexStore } from './store/index-store'

export type OpenIndex = {
  store: IndexStore
  sessions: RefreshSessions
  /** Limits for one question, and the signal that ends it with the plugin. */
  budget?: FlowBudgetOptions
}

const CONSUMERS: ReadonlySet<string> = new Set([
  'plugin',
  'desktop',
  'local-cli',
  'paired-device',
  'avatar'
])

function projectOf({ invocation }: IndexContext): string {
  const [projectKey, ...others] = invocation?.projectKeys ?? []
  if (!invocation || !CONSUMERS.has(invocation.kind) || !projectKey || others.length > 0) {
    throw new Error('scope_denied')
  }
  return projectKey
}

/** The answer to one question, for whoever the host let ask about this project. */
export async function answerFlow(
  operation: FlowOperation,
  context: IndexContext,
  { store, sessions, budget }: OpenIndex,
  input: FlowInput
): Promise<FlowResult> {
  const projectKey = projectOf(context)
  return readFlow(operation, projectKey, input, {
    store,
    budget,
    status: (request) => sessions.status(context, request),
    async confirm(workspaceId) {
      const approval = approvalOf(await context.projects.catalog())
      if (!approval.get(projectKey)?.has(workspaceId)) {
        store.purge(approval)
        throw new Error('scope_denied')
      }
    }
  })
}

/** Answers a scoped request. The host has checked the consumer, the version and the grant. */
export async function provideFlow(
  operation: FlowOperation,
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<FlowResult> {
  const projectKey = projectOf(context)
  const input = (operation === 'change_impact' ? impactInput : flowInput).safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  const approval = approvalOf(await context.projects.catalog())
  const index = await open()
  // Before the check, so a call that comes too late still removes what it can't read any more.
  index.store.purge(approval)
  if (!approval.has(projectKey)) {
    throw new Error('scope_denied')
  }
  return answerFlow(operation, context, index, input.data)
}

import type { Context, Invocation } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { FlowCancelled, type FlowBudgetOptions } from '../flow/flow-budget'
import { purgeUngranted, type OpenIndex } from '../flow-provider'
import { GenerationGone } from '../flow/indexed-modules'
import type { PinnedIndex } from '../flow/pinned-index'
import { withPairedWorkspaceIds } from '../paired-workspace-ids'
import { approvalOf } from '../project-approval'
import type { IndexContext } from '../refresh/index-context'
import { THIS_HOST } from '../refresh/index-request'
import type { Approval } from '../store/index-store'
import { runningRequests } from './running-requests'

export type ExplorerContext = IndexContext & Pick<Context, 'fileReferences' | 'reviewNotes'>
export type Refusal = { status: 'unavailable'; reason: string }

/** One command of the panel, for the project the host checked for this caller. */
export type ExplorerCall<T> = {
  context: ExplorerContext
  caller: Invocation
  input: T
  approval: Approval
  index: OpenIndex
  budget: FlowBudgetOptions
}
export type ExplorerCommand = (
  context: ExplorerContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
) => Promise<unknown>

export const projectKey = z
  .string()
  .regex(/^(project|folder):[^\0\r\n]+$/)
  .max(4096)
/** Chosen by the panel, so that it can say which question nobody waits for any more. */
export const requestId = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/)

export function panelCaller({ invocation }: ExplorerContext): Invocation {
  if (!invocation || (invocation.kind !== 'desktop' && invocation.kind !== 'paired-device')) {
    throw new Error('scope_denied')
  }
  return invocation
}

export function unavailable(reason: string): Refusal {
  return { status: 'unavailable', reason }
}

export function explorerCommand<T extends { projectKey: string; requestId?: string | undefined }>(
  schema: z.ZodType<T>,
  run: (call: ExplorerCall<T>) => Promise<object> | object
): ExplorerCommand {
  return withPairedWorkspaceIds(async (context: ExplorerContext, raw, open) => {
    const caller = panelCaller(context)
    const parsed = schema.safeParse(raw)
    if (!parsed.success) {
      return unavailable('invalid_argument')
    }
    const input = parsed.data
    const [granted, ...others] = caller.projectKeys
    if (granted !== input.projectKey || others.length > 0) {
      throw new Error('scope_denied')
    }
    const approval = approvalOf(await context.projects.catalog())
    const index = await open()
    // Before the check, so a call that comes too late still removes what it can't read any more.
    purgeUngranted(index, approval)
    if (!approval.has(input.projectKey)) {
      throw new Error('scope_denied')
    }
    const asked = runningRequests.begin(caller, input.requestId)
    const { signal } = index.budget ?? {}
    const budget = {
      ...index.budget,
      signal: signal ? AbortSignal.any([signal, asked.signal]) : asked.signal
    }
    try {
      return await run({ context, caller, input, approval, index, budget })
    } catch (error) {
      if (error instanceof FlowCancelled) {
        return unavailable('cancelled')
      }
      if (error instanceof GenerationGone) {
        return unavailable('generation_unavailable')
      }
      throw error
    } finally {
      asked.end()
    }
  })
}

/** Runs `answer` on one index of the project, which a refresh or a revoked grant can take away. */
export function withGeneration<T extends { projectKey: string; generationId: string }>(
  answer: (call: ExplorerCall<T>, found: PinnedIndex) => Promise<object> | object
): (call: ExplorerCall<T>) => Promise<object> {
  return async (call) => {
    const { index, input } = call
    const found = index.store.generation(THIS_HOST, input.projectKey, input.generationId)
    return found ? answer(call, found) : unavailable('generation_unavailable')
  }
}

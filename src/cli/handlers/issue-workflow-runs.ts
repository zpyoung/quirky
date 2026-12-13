import {
  WORKFLOW_RUN_STATES,
  type ContinuingWork,
  type WorkflowRunDetail,
  type WorkflowRunPreview,
  type WorkflowRunSummary
} from '../../shared/issues/workflows/workflow-run-types'
import { EXIT_CODE } from '../../shared/public-rpc/error-contract'
import { ISSUE_WORKFLOWS_RPC_METHOD as METHOD } from '../../shared/rpc-contract/issue-workflows-params'
import type { RuntimeRpcSuccess } from '../../shared/runtime-rpc-envelope'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime-client'
import { enumListFlag, issueTarget, listFlag, valueFlag } from './issue-arguments'
import { positiveIntegerFlag, print, runIdArgument, workflowSlug } from './issue-workflow-arguments'
import { formatCancelledRun, formatRun, formatRuns } from './issue-workflow-format'
import { workflowRequest } from './issue-workflow-request'

type Preview = { workflowRev: number; items: WorkflowRunPreview[] }

const NO_PLAN = 'No start-work step'

async function approveRun(ctx: HandlerContext): Promise<void> {
  const runId = runIdArgument(ctx)
  let offerId = valueFlag(ctx, 'offer')
  if (offerId === undefined) {
    const { result } = await workflowRequest<{ run: WorkflowRunDetail }>(ctx, METHOD.runsGet, {
      runId
    })
    if (!result.run.offer) {
      throw new RuntimeClientError('conflict', `Run ${runId} is not waiting for an approval`, {
        reason: 'no_open_offer'
      })
    }
    offerId = result.run.offer.id
    if (!ctx.json) {
      console.log(
        `Approving offer ${offerId}: ${result.run.offer.plan?.summary ?? 'the open wait'}`
      )
    }
  }
  const response = await workflowRequest<{ run: WorkflowRunSummary }>(ctx, METHOD.runsApprove, {
    offerId
  })
  print(ctx, response, formatRun)
}

function plainRunCommand(
  method: typeof METHOD.runsDismiss | typeof METHOD.runsRetry
): CommandHandler {
  return async (ctx) => {
    const step = method === METHOD.runsRetry ? valueFlag(ctx, 'step') : undefined
    const response = await workflowRequest<{ run: WorkflowRunSummary }>(ctx, method, {
      runId: runIdArgument(ctx),
      ...(step === undefined ? {} : { stepId: step })
    })
    print(ctx, response, formatRun)
  }
}

function distinctPlans(items: WorkflowRunPreview[]): string[] {
  const issuesByPlan = new Map<string, string[]>()
  for (const item of items) {
    const summary = item.plan?.summary ?? NO_PLAN
    issuesByPlan.set(summary, [...(issuesByPlan.get(summary) ?? []), item.issueId])
  }
  return [...issuesByPlan].map(([summary, issues]) => `Plan: ${summary} (${issues.join(', ')})`)
}

/**
 * Starts what the host previewed and nothing else: each item carries back the revision, step and
 * plan hash it was shown, so an edit in between refuses the start instead of running something new.
 */
async function runWorkflow(ctx: HandlerContext): Promise<void> {
  const workflow = workflowSlug(ctx)
  const target = await issueTarget(ctx)
  const named = listFlag(ctx, 'issue')
  const useMatches = ctx.flags.has('matches')
  if ((named === undefined) === !useMatches) {
    throw new RuntimeClientError('invalid_argument', 'Pass exactly one of --issue or --matches')
  }
  const issues =
    named ??
    (await workflowRequest<{ issues: string[] }>(ctx, METHOD.matches, { target, workflow })).result
      .issues
  const preview = await workflowRequest<Preview>(ctx, METHOD.preview, {
    target,
    workflow,
    issues
  })
  const blocked = preview.result.items.filter((item) => !item.startable)
  const startable = preview.result.items.filter(
    (item) => item.startable && !(useMatches && item.heldBy === 'branch')
  )
  for (const item of preview.result.items) {
    if (item.startable && useMatches && item.heldBy === 'branch') {
      console.error(`Skipped ${item.issueId}: its branch ${item.branch ?? ''} is not merged yet`)
    }
  }
  if (!ctx.json) {
    for (const line of distinctPlans(startable)) {
      console.log(line)
    }
  }
  const started: RuntimeRpcSuccess<{ runs: WorkflowRunSummary[] }> =
    startable.length === 0
      ? { ...preview, result: { runs: [] } }
      : await workflowRequest<{ runs: WorkflowRunSummary[] }>(ctx, METHOD.runsStart, {
          target,
          workflow,
          workflowRev: preview.result.workflowRev,
          items: startable.map((item) => ({
            issue: item.issueId,
            stepId: item.stepId,
            planHash: item.plan?.hash ?? null
          }))
        })
  print(ctx, started, (result) => (result.runs.length > 0 ? formatRuns(result) : 'Nothing started'))
  for (const item of blocked) {
    console.error(`${item.issueId} cannot start: ${item.blockedBy ?? 'it is not available'}`)
  }
  if (blocked.length > 0) {
    process.exitCode = EXIT_CODE.conflict
  }
}

export const ISSUE_WORKFLOW_RUN_HANDLERS: Record<string, CommandHandler> = {
  'issue workflow run': runWorkflow,
  'issue workflow runs': async (ctx) => {
    const states = enumListFlag(ctx, 'state', WORKFLOW_RUN_STATES)
    const workflow = valueFlag(ctx, 'workflow')
    const issue = valueFlag(ctx, 'issue')
    const limit = positiveIntegerFlag(ctx, 'limit')
    const response = await workflowRequest<{ runs: WorkflowRunSummary[] }>(ctx, METHOD.runsList, {
      target: await issueTarget(ctx),
      ...(states === undefined ? {} : { states }),
      ...(workflow === undefined ? {} : { workflow }),
      ...(issue === undefined ? {} : { issue }),
      ...(limit === undefined ? {} : { limit })
    })
    print(ctx, response, formatRuns)
  },
  'issue workflow approve': approveRun,
  'issue workflow dismiss': plainRunCommand(METHOD.runsDismiss),
  'issue workflow retry': plainRunCommand(METHOD.runsRetry),
  'issue workflow cancel': async (ctx) => {
    const response = await workflowRequest<{
      run: WorkflowRunSummary
      continuing: ContinuingWork[]
    }>(ctx, METHOD.runsCancel, { runId: runIdArgument(ctx) })
    print(ctx, response, formatCancelledRun)
  }
}

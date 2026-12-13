import type {
  SaveWorkflowResult,
  WorkflowDetail,
  WorkflowDryRun,
  WorkflowHostSettings,
  WorkflowSummary
} from '../../shared/issues/workflows/workflow-run-types'
import type { IssueTarget } from '../../shared/rpc-contract/issues-params'
import { ISSUE_WORKFLOWS_RPC_METHOD as METHOD } from '../../shared/rpc-contract/issue-workflows-params'
import type { RuntimeRpcSuccess } from '../../shared/runtime-rpc-envelope'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime-client'
import { issueTarget, listFlag, requiredFlag, revisionFlag, valueFlag } from './issue-arguments'
import {
  assumptions,
  definitionPatch,
  positiveIntegerFlag,
  print,
  reportingProblems,
  workflowSlug
} from './issue-workflow-arguments'
import {
  newWorkflowYaml,
  patchedWorkflowYaml,
  readWorkflowFile,
  starterWorkflowYaml
} from './issue-workflow-drafts'
import {
  formatDryRun,
  formatSavedWorkflow,
  formatWorkflowDetail,
  formatWorkflowList,
  proposalNotice
} from './issue-workflow-format'
import { workflowRequest } from './issue-workflow-request'
import { ISSUE_WORKFLOW_RUN_HANDLERS } from './issue-workflow-runs'

type WorkflowList = { workflows: WorkflowSummary[]; settings: WorkflowHostSettings }

/** Prints a save, and tells the caller when the host kept it as a proposal instead of applying it. */
function printSave(ctx: HandlerContext, response: RuntimeRpcSuccess<SaveWorkflowResult>): void {
  print(ctx, response, formatSavedWorkflow)
  const notice = proposalNotice(response.result)
  if (notice) {
    console.error(notice)
  }
}

async function takenSlugs(ctx: HandlerContext, target: IssueTarget): Promise<Set<string>> {
  const taken = new Set<string>()
  for (const archived of [false, true]) {
    const listed = await workflowRequest<WorkflowList>(ctx, METHOD.list, {
      target,
      ...(archived ? { archived } : {})
    })
    for (const workflow of listed.result.workflows) {
      taken.add(workflow.slug)
    }
  }
  return taken
}

async function createWorkflow(ctx: HandlerContext): Promise<void> {
  const file = valueFlag(ctx, 'file')
  const template = valueFlag(ctx, 'template')
  if ((file === undefined) === (template === undefined)) {
    throw new RuntimeClientError('invalid_argument', 'Pass exactly one of --file or --template')
  }
  const target = await issueTarget(ctx)
  const taken = await takenSlugs(ctx, target)
  const name = valueFlag(ctx, 'name')
  const yaml =
    template === undefined
      ? newWorkflowYaml(await readWorkflowFile(requiredFlag(ctx, 'file'), ctx.cwd), name, taken)
      : starterWorkflowYaml(template, name, taken)
  const response = await reportingProblems(() =>
    workflowRequest<SaveWorkflowResult>(ctx, METHOD.save, { target, yaml })
  )
  printSave(ctx, response)
}

async function editWorkflow(ctx: HandlerContext): Promise<void> {
  const workflow = workflowSlug(ctx)
  const file = valueFlag(ctx, 'file')
  const patch = definitionPatch(ctx)
  const hasPatch = Object.keys(patch).length > 0
  if (file === undefined && !hasPatch) {
    throw new RuntimeClientError('invalid_argument', 'Edit requires --file or a field to change')
  }
  if (file !== undefined && hasPatch) {
    throw new RuntimeClientError('invalid_argument', 'Use either --file or the field flags')
  }
  const target = await issueTarget(ctx)
  let ifRevision = revisionFlag(ctx)
  let yaml: string
  if (file === undefined) {
    const { result } = await workflowRequest<{ workflow: WorkflowDetail }>(ctx, METHOD.get, {
      target,
      workflow
    })
    yaml = patchedWorkflowYaml(result.workflow, patch)
    ifRevision ??= result.workflow.liveRev ?? undefined
  } else {
    yaml = await readWorkflowFile(file, ctx.cwd)
  }
  const response = await reportingProblems(() =>
    workflowRequest<SaveWorkflowResult>(ctx, METHOD.save, {
      target,
      workflow,
      yaml,
      ...(ifRevision === undefined ? {} : { ifRevision })
    })
  )
  printSave(ctx, response)
}

function setEnabled(enabled: boolean): CommandHandler {
  return async (ctx) => {
    const response = await workflowRequest<SaveWorkflowResult>(ctx, METHOD.setEnabled, {
      target: await issueTarget(ctx),
      workflow: workflowSlug(ctx),
      enabled
    })
    printSave(ctx, response)
  }
}

function setArchived(method: typeof METHOD.archive | typeof METHOD.restore): CommandHandler {
  return async (ctx) => {
    const response = await workflowRequest<SaveWorkflowResult>(ctx, method, {
      target: await issueTarget(ctx),
      workflow: workflowSlug(ctx)
    })
    printSave(ctx, response)
  }
}

async function testWorkflow(ctx: HandlerContext): Promise<void> {
  const file = valueFlag(ctx, 'file')
  const assume = assumptions(ctx)
  const response = await reportingProblems(async () =>
    workflowRequest<WorkflowDryRun>(ctx, METHOD.test, {
      target: await issueTarget(ctx),
      workflow: workflowSlug(ctx),
      issue: requiredFlag(ctx, 'issue'),
      ...(file === undefined ? {} : { yaml: await readWorkflowFile(file, ctx.cwd) }),
      ...(assume === undefined ? {} : { assume })
    })
  )
  print(ctx, response, formatDryRun)
}

async function orderWorkflows(ctx: HandlerContext): Promise<void> {
  const slugs = listFlag(ctx, 'workflow') ?? []
  if (slugs.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Name the workflows to put first')
  }
  const response = await workflowRequest<{ workflows: WorkflowSummary[] }>(ctx, METHOD.reorder, {
    target: await issueTarget(ctx),
    workflows: slugs
  })
  print(ctx, response, formatWorkflowList)
}

export const ISSUE_WORKFLOW_HANDLERS: Record<string, CommandHandler> = {
  'issue workflow list': async (ctx) => {
    const archived = ctx.flags.has('archived')
    const response = await workflowRequest<WorkflowList>(ctx, METHOD.list, {
      target: await issueTarget(ctx),
      ...(archived ? { archived } : {})
    })
    print(ctx, response, formatWorkflowList)
  },
  'issue workflow show': async (ctx) => {
    const rev = positiveIntegerFlag(ctx, 'rev')
    const response = await workflowRequest<{ workflow: WorkflowDetail }>(ctx, METHOD.get, {
      target: await issueTarget(ctx),
      workflow: workflowSlug(ctx),
      ...(rev === undefined ? {} : { rev })
    })
    print(ctx, response, (result) =>
      formatWorkflowDetail(result.workflow, { yaml: ctx.flags.has('yaml') })
    )
  },
  'issue workflow create': createWorkflow,
  'issue workflow edit': editWorkflow,
  'issue workflow enable': setEnabled(true),
  'issue workflow disable': setEnabled(false),
  'issue workflow archive': setArchived(METHOD.archive),
  'issue workflow restore': setArchived(METHOD.restore),
  'issue workflow order': orderWorkflows,
  'issue workflow test': testWorkflow,
  ...ISSUE_WORKFLOW_RUN_HANDLERS
}

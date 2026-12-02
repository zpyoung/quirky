import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  type DecisionDetail,
  type DecisionMutationResult,
  type DecisionRecord,
  type IssueClaimResult,
  type IssueCreateResult,
  type IssueDetail,
  type IssueListResult,
  type IssueMutationResult,
  type IssueRelationKind,
  type IssueTriageResult
} from '../../shared/issues/issue-types'
import { EXIT_CODE } from '../../shared/public-rpc/error-contract'
import { ISSUES_RPC_METHOD } from '../../shared/rpc-contract/issues-params'
import type { RuntimeRpcSuccess } from '../../shared/runtime-rpc-envelope'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'
import {
  cancelReasonFlag,
  decisionStatusFlag,
  enumListFlag,
  issueKindFlag,
  issuePriorityFlag,
  issueStatusFlag,
  issueTarget,
  itemId,
  listFlag,
  optionalIssueTarget,
  requiredFlag,
  revisionFlag,
  valueFlag
} from './issue-arguments'
import {
  formatClaim,
  formatCreateResult,
  formatDecisionDetail,
  formatDecisionList,
  formatDecisionMutation,
  formatIssueDetail,
  formatIssueList,
  formatMutation,
  formatTriage
} from './issue-format'
import { issueRequest } from './issue-request'

const RELATION_FLAGS: readonly { flag: string; relation: IssueRelationKind }[] = [
  { flag: 'duplicate-of', relation: 'duplicate_of' },
  { flag: 'related', relation: 'related' },
  { flag: 'blocks', relation: 'blocks' }
]

function print<T>(
  ctx: HandlerContext,
  response: RuntimeRpcSuccess<T>,
  format: (value: T) => string
) {
  printResult(response, ctx.json, format)
}

/** Fields shared by `issue create` and `issue update`; absent flags stay absent so update leaves them alone. */
function issueFields(ctx: HandlerContext) {
  const labels = listFlag(ctx, 'label')
  const location = valueFlag(ctx, 'location')
  return {
    title: valueFlag(ctx, 'title'),
    description: valueFlag(ctx, 'description'),
    kind: issueKindFlag(ctx),
    priority: issuePriorityFlag(ctx),
    ...(labels ? { labels } : {}),
    ...(location !== undefined ? { location } : {})
  }
}

function hasValue(fields: Record<string, unknown>): boolean {
  return Object.values(fields).some((value) => value !== undefined)
}

async function createIssue(ctx: HandlerContext): Promise<void> {
  const fields = issueFields(ctx)
  if (!fields.kind) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --kind')
  }
  const title = requiredFlag(ctx, 'title')
  const response = await issueRequest<IssueCreateResult>(ctx, ISSUES_RPC_METHOD.create, {
    ...fields,
    title,
    target: await issueTarget(ctx),
    ...(ctx.flags.has('not-duplicate') ? { notDuplicate: true } : {})
  })
  print(ctx, response, formatCreateResult)
  if (response.result.kind === 'duplicates') {
    process.exitCode = EXIT_CODE.conflict
  } else if (response.result.hint) {
    console.error(response.result.hint)
  }
}

async function updateIssue(ctx: HandlerContext): Promise<void> {
  const fields = {
    ...issueFields(ctx),
    status: issueStatusFlag(ctx),
    cancelReason: cancelReasonFlag(ctx),
    ifRevision: revisionFlag(ctx)
  }
  if (!hasValue(fields)) {
    throw new RuntimeClientError('invalid_argument', 'Update requires at least one field to change')
  }
  const response = await issueRequest<IssueMutationResult>(ctx, ISSUES_RPC_METHOD.update, {
    ...fields,
    id: itemId(ctx),
    target: await optionalIssueTarget(ctx)
  })
  print(ctx, response, formatMutation)
}

async function relateIssue(ctx: HandlerContext): Promise<void> {
  const chosen = RELATION_FLAGS.filter(({ flag }) => ctx.flags.has(flag))
  if (chosen.length !== 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass exactly one of --duplicate-of, --related or --blocks'
    )
  }
  const { flag, relation } = chosen[0]
  const response = await issueRequest<IssueMutationResult>(ctx, ISSUES_RPC_METHOD.relate, {
    id: itemId(ctx),
    target: await optionalIssueTarget(ctx),
    relation,
    otherId: requiredFlag(ctx, flag),
    ...(ctx.flags.has('remove') ? { remove: true } : {})
  })
  print(ctx, response, formatMutation)
}

async function nextIssue(ctx: HandlerContext): Promise<void> {
  const target = await issueTarget(ctx)
  if (ctx.flags.has('claim')) {
    const response = await issueRequest<IssueClaimResult>(ctx, ISSUES_RPC_METHOD.claim, { target })
    print(ctx, response, (result) => formatClaim(result, true))
    return
  }
  const listed = await issueRequest<IssueListResult>(ctx, ISSUES_RPC_METHOD.list, {
    target,
    readyOnly: true,
    limit: 1
  })
  const result: IssueClaimResult = {
    issue: listed.result.issues[0] ?? null,
    revision: listed.result.revision
  }
  print(ctx, { ...listed, result }, (value) => formatClaim(value, false))
}

function decisionFields(ctx: HandlerContext) {
  return {
    title: valueFlag(ctx, 'title'),
    status: decisionStatusFlag(ctx),
    context: valueFlag(ctx, 'context'),
    decision: valueFlag(ctx, 'decision'),
    consequences: valueFlag(ctx, 'consequences'),
    supersededBy: valueFlag(ctx, 'superseded-by')
  }
}

export const ISSUE_HANDLERS: Record<string, CommandHandler> = {
  'issue list': async (ctx) => {
    const response = await issueRequest<IssueListResult>(ctx, ISSUES_RPC_METHOD.list, {
      target: await issueTarget(ctx),
      status: enumListFlag(ctx, 'status', ISSUE_STATUSES),
      kind: enumListFlag(ctx, 'kind', ISSUE_KINDS),
      priority: enumListFlag(ctx, 'priority', ISSUE_PRIORITIES),
      label: listFlag(ctx, 'label'),
      text: valueFlag(ctx, 'text')
    })
    print(ctx, response, formatIssueList)
  },
  'issue show': async (ctx) => {
    const response = await issueRequest<IssueDetail>(ctx, ISSUES_RPC_METHOD.get, {
      id: itemId(ctx),
      target: await optionalIssueTarget(ctx)
    })
    print(ctx, response, formatIssueDetail)
  },
  'issue create': createIssue,
  'issue update': updateIssue,
  'issue comment': async (ctx) => {
    const response = await issueRequest<IssueMutationResult>(ctx, ISSUES_RPC_METHOD.comment, {
      id: itemId(ctx),
      target: await optionalIssueTarget(ctx),
      body: requiredFlag(ctx, 'body')
    })
    print(ctx, response, formatMutation)
  },
  'issue relate': relateIssue,
  'issue next': nextIssue,
  'issue triage': async (ctx) => {
    const response = await issueRequest<IssueTriageResult>(ctx, ISSUES_RPC_METHOD.triage, {
      target: await issueTarget(ctx)
    })
    print(ctx, response, formatTriage)
  },
  'issue decision list': async (ctx) => {
    const response = await issueRequest<DecisionRecord[]>(ctx, ISSUES_RPC_METHOD.decisionsList, {
      target: await issueTarget(ctx)
    })
    print(ctx, response, formatDecisionList)
  },
  'issue decision show': async (ctx) => {
    const response = await issueRequest<DecisionDetail>(ctx, ISSUES_RPC_METHOD.decisionsGet, {
      id: itemId(ctx),
      target: await optionalIssueTarget(ctx)
    })
    print(ctx, response, formatDecisionDetail)
  },
  'issue decision create': async (ctx) => {
    const response = await issueRequest<DecisionMutationResult>(
      ctx,
      ISSUES_RPC_METHOD.decisionsCreate,
      { ...decisionFields(ctx), title: requiredFlag(ctx, 'title'), target: await issueTarget(ctx) }
    )
    print(ctx, response, formatDecisionMutation)
  },
  'issue decision update': async (ctx) => {
    const fields = { ...decisionFields(ctx), ifRevision: revisionFlag(ctx) }
    if (!hasValue(fields)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Update requires at least one field to change'
      )
    }
    const response = await issueRequest<DecisionMutationResult>(
      ctx,
      ISSUES_RPC_METHOD.decisionsUpdate,
      { ...fields, id: itemId(ctx), target: await optionalIssueTarget(ctx) }
    )
    print(ctx, response, formatDecisionMutation)
  }
}

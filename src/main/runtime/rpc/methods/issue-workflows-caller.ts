import type Database from '../../../sqlite/sync-database'
import { IssuesError } from '../../../../shared/issues/issues-error'
import type { IssueTarget } from '../../../issues/issue-project-resolution'
import { readIssueMatchFacts } from '../../../issues/issue-store'
import { findSubjectUid } from '../../../issues/issues-lookup'
import type { IssuesService } from '../../../issues/issues-service'
import {
  readWorkflowBySlug,
  type WorkflowRow
} from '../../../issues/workflows/workflow-definitions'
import type { IssueWorkflowEngine } from '../../../issues/workflows/workflow-engine'
import {
  CallerNotAllowedError,
  humanReviewerFrom,
  type HumanReviewer
} from '../../../issues/workflows/workflow-human-reviewer'
import type { RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { hasUserTransportProvenance } from '../user-transport-provenance'

type CallerContext = Pick<RpcContext, 'caller' | 'clientKind'>

/**
 * Whether a person is behind the call. Only the desktop and the paired phone prove it; the CLI,
 * the avatar and a runtime-paired client are agents, whatever their params claim.
 */
export function isPersonCall(context: CallerContext): boolean {
  return hasUserTransportProvenance(context.caller, context.clientKind)
}

function callerNotAllowed(message: string): PublicRpcError {
  return new PublicRpcError('unauthorized', 'caller_not_allowed', [], undefined, message)
}

/** Refuses a caller that is not a person; used for the owner's spend controls. */
export function requirePerson(context: CallerContext, message: string): void {
  if (!isPersonCall(context)) {
    throw callerNotAllowed(message)
  }
}

/** The reviewer the revision service demands, or `caller_not_allowed` for anyone who is not a person. */
export function reviewerFor(context: CallerContext): HumanReviewer {
  try {
    return humanReviewerFrom(context)
  } catch (error) {
    throw error instanceof CallerNotAllowedError ? callerNotAllowed(error.message) : error
  }
}

export type WorkflowHost = { engine: IssueWorkflowEngine; service: IssuesService }

/** The issues service and its workflow engine, or `unavailable` on a host that has neither. */
export function workflowHost(runtime: RpcContext['runtime']): WorkflowHost {
  const service = runtime.requireIssuesService()
  const engine = runtime.getIssueWorkflowEngine()
  if (!engine) {
    throw new IssuesError('unavailable', 'Issue workflows are unavailable on this host')
  }
  return { engine, service }
}

/** The workflow a slug names in the target's project, archived ones included. */
export async function resolveWorkflow(
  host: WorkflowHost,
  target: IssueTarget,
  slug: string
): Promise<{ projectKey: string; workflow: WorkflowRow }> {
  const projectKey = await host.service.resolveProjectKey(target)
  const workflow = readWorkflowBySlug(host.engine.readConnection(), projectKey, slug)
  if (!workflow) {
    throw new IssuesError('not_found', `No workflow named ${slug}`)
  }
  return { projectKey, workflow }
}

/** The uid of an issue named by its display id, which must belong to the workflow's project. */
export function resolveProjectIssue(
  db: Database.Database,
  issueId: string,
  projectKey: string
): string {
  const uid = findSubjectUid(db, issueId, [projectKey], 'issue')
  if (readIssueMatchFacts(db, uid)?.projectKey !== projectKey) {
    throw new IssuesError('invalid_argument', `${issueId} is not in this project`)
  }
  return uid
}

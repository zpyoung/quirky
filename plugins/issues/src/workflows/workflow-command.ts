import type { DatabaseSync } from 'node:sqlite'
import { IssuesError } from '../issues-error'
import type { IssueTarget } from '../issue-project-resolution'
import { readIssueMatchFacts } from '../issue-store'
import { findSubjectUid } from '../issues-lookup'
import type { IssuesService } from '../issues-service'
import { readWorkflowBySlug, type WorkflowRow } from './workflow-definitions'
import type { IssueWorkflowEngine } from './workflow-engine'
import { humanReviewerFrom, type HumanReviewer } from './workflow-human-reviewer'
import type { Invocation } from '@quirky/plugin-sdk'
import type { IssueActor } from '../issue-types'
import { z } from 'zod'
type WorkflowHost = {
  engine: IssueWorkflowEngine
  service: IssuesService
  actor: IssueActor
  caller: Invocation
}

export function isPersonCall(context: WorkflowHost): boolean {
  return context.caller.kind === 'desktop'
}
export function requirePerson(context: WorkflowHost, message: string) {
  if (!isPersonCall(context)) {
    throw new IssuesError('invalid_argument', message)
  }
}
export function reviewerFor(context: WorkflowHost): HumanReviewer {
  return humanReviewerFrom({ caller: context.caller, clientKind: context.caller.clientKind })
}

export function command<T>(spec: {
  name: string
  params: z.ZodType<T>
  handler: (params: T, host: WorkflowHost) => unknown
}) {
  return {
    id: spec.name,
    run(host: WorkflowHost, input: unknown) {
      const params = spec.params.parse(input)
      const { runId, offerId } = z
        .object({ runId: z.string().optional(), offerId: z.string().optional() })
        .parse(params)
      if (runId || offerId) {
        const row = host.engine
          .readConnection()
          .prepare(`SELECT r.id FROM workflow_runs r
         WHERE r.project_key IN (SELECT value FROM json_each(?))
         AND (? IS NULL OR r.id=?)
         AND (? IS NULL OR EXISTS(SELECT 1 FROM workflow_offers o WHERE o.id=? AND o.run_id=r.id))`)
          .get(
            JSON.stringify(host.service.approvedKeys()),
            runId ?? null,
            runId ?? null,
            offerId ?? null,
            offerId ?? null
          )
        if (!row) {
          throw new IssuesError('not_found', 'Workflow run not found')
        }
      }
      return spec.handler(params, host)
    }
  }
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
export function resolveProjectIssue(db: DatabaseSync, issueId: string, projectKey: string): string {
  const uid = findSubjectUid(db, issueId, [projectKey], 'issue')
  if (readIssueMatchFacts(db, uid)?.projectKey !== projectKey) {
    throw new IssuesError('invalid_argument', `${issueId} is not in this project`)
  }
  return uid
}

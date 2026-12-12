import { IssuesError } from '../../../shared/issues/issues-error'
import type { IssueActor } from '../../../shared/issues/issue-types'
import type { IssueWorkflowHoldSubject } from '../../../shared/avatar/avatar-hold-keys'
import type { IssueWorkflowEngine } from './workflow-engine'
import type { HumanReviewer } from './workflow-human-reviewer'

/** The part of the engine a Needs you answer drives. */
export type WorkflowAnswerEngine = Pick<IssueWorkflowEngine, 'approve' | 'dismiss'> & {
  revisions: Pick<IssueWorkflowEngine['revisions'], 'reviewRevision'>
}

/** Thrown when what the answer named is gone or already decided, so the item should read as ended. */
export class WorkflowAnswerRefusedError extends Error {
  constructor(
    readonly reason: 'already_decided' | 'not_found',
    message: string,
    readonly detail: string | null
  ) {
    super(message)
    this.name = 'WorkflowAnswerRefusedError'
  }
}

/** Whether answering this subject must come from a person, not from a paired runtime client. */
export function needsHumanReviewer(subject: IssueWorkflowHoldSubject): boolean {
  return subject.type === 'revision'
}

const YOU: IssueActor = { kind: 'human' }

function refusalOf(error: unknown): unknown {
  if (!(error instanceof IssuesError)) {
    return error
  }
  if (error.code === 'conflict') {
    const reason = typeof error.details?.reason === 'string' ? error.details.reason : null
    return new WorkflowAnswerRefusedError('already_decided', error.message, reason)
  }
  if (error.code === 'not_found') {
    return new WorkflowAnswerRefusedError('not_found', error.message, null)
  }
  return error
}

/**
 * Carries a Needs you answer to the thing it names: an offer is approved or dismissed by its own
 * id, never by "the current offer", and a revision is decided by its number and the text hash the
 * card showed. A revision needs the `HumanReviewer` the caller's transport proved.
 */
export async function applyWorkflowAnswer(
  engine: WorkflowAnswerEngine,
  subject: IssueWorkflowHoldSubject,
  approve: boolean,
  reviewer: HumanReviewer | null
): Promise<void> {
  try {
    switch (subject.type) {
      case 'offer':
        await (approve
          ? engine.approve({ offerId: subject.offerId }, YOU)
          : engine.dismiss({ offerId: subject.offerId }, YOU))
        return
      case 'revision':
        if (!reviewer) {
          throw new Error('A revision is decided by a person')
        }
        engine.revisions.reviewRevision(
          {
            workflowUid: subject.workflowUid,
            rev: subject.rev,
            contentHash: subject.contentHash,
            decision: approve ? 'accept' : 'reject'
          },
          reviewer
        )
        return
      case 'attention':
        throw new Error('A Needs attention update is cleared, not answered')
    }
  } catch (error) {
    throw refusalOf(error)
  }
}

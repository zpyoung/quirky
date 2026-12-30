import { z } from 'zod'
import { isIssueClosed, type IssueDetail } from '../../../plugins/issues/src/issue-types'
import { IssueUpdateInputSchema } from '../../../plugins/issues/src/issues-params'

const statusState = z.object({
  status: IssueUpdateInputSchema.shape.status.unwrap(),
  cancelReason: IssueUpdateInputSchema.shape.cancelReason.nullish()
})

export function planIssueUndo(issues: Iterable<IssueDetail>, activityId: string) {
  for (const detail of issues) {
    const index = detail.activity.findIndex((item) => item.id === activityId)
    if (index === -1) {
      continue
    }
    const event = detail.activity[index]
    if (event.type !== 'status') {
      return {
        ok: false,
        code: 'invalid_argument',
        message: 'Only issue status changes can be undone'
      } as const
    }
    const { issue } = detail
    const from = { status: issue.status, cancelReason: issue.cancelReason }
    const latest = detail.activity.findLastIndex(
      ({ type }) => type === 'status' || type === 'claim' || type === 'undo'
    )
    if (
      latest !== index ||
      from.status !== event.to?.status ||
      from.cancelReason !== (event.to?.cancelReason ?? null)
    ) {
      return {
        ok: false,
        code: 'conflict',
        message: 'The issue status changed after this activity'
      } as const
    }
    const previous = statusState.parse(event.from)
    const status = previous.status
    const cancelReason = status === 'canceled' ? (previous.cancelReason ?? null) : null
    if (status === 'canceled' && cancelReason === null) {
      return {
        ok: false,
        code: 'invalid_argument',
        message: 'cancelReason is required when canceling an issue'
      } as const
    }
    return {
      ok: true,
      detail,
      issue: {
        ...issue,
        status,
        cancelReason,
        ...(isIssueClosed(status) ? { workedBy: null } : {})
      },
      from,
      to: { status, cancelReason, undoes: activityId }
    } as const
  }
  return { ok: false, code: 'not_found', message: 'Activity not available' } as const
}

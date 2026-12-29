import type { IssueDetail, IssueRecord, IssueStatus } from '../../../plugins/issues/src/issue-types'

export type { IssueRecord, IssueStatus }

export type DesignProps = {
  issues: IssueRecord[]
  selected: IssueDetail | null
  open: (id: string) => void
  close: () => void
  create: () => void
  move: (issue: IssueRecord, status: IssueStatus) => void
  comment: (body: string) => void
}

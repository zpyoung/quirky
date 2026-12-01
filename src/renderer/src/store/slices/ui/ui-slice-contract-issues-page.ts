import type { TopLevelView } from '../../../../../shared/ui-chrome-types'
import type { IssueTarget } from '@/runtime/runtime-issues-client'

export type IssuesPageData = { target?: IssueTarget; environmentId?: string; title?: string }

export type UISliceIssuesPage = {
  previousViewBeforeIssues: Exclude<TopLevelView, 'issues' | 'ledger'>
  issuesPageData: IssuesPageData
  openIssuesPage: (data?: IssuesPageData) => void
  closeIssuesPage: () => void
}

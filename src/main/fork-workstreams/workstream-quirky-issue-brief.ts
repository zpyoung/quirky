import { IssuesError } from '../../shared/issues/issues-error'
import type { IssueDetail, IssueRecord } from '../../shared/issues/issue-types'
import type { TrackerBriefDetails } from './workstream-folder'

type IssueReader = { get(ref: { id: string }): Promise<IssueDetail> }

/** What a Quirky issue adds to a workstream brief beyond its id and title. */
function quirkyIssueBriefDetails(issue: IssueRecord): TrackerBriefDetails {
  const facts = [`Kind: ${issue.kind}`, `Priority: ${issue.priority}`]
  if (issue.location) {
    const { path, line } = issue.location
    facts.push(`Location: ${line === undefined ? path : `${path}:${line}`}`)
  }
  return { description: issue.description, facts }
}

/**
 * Brief details for a Quirky issue in this host's issue store, or null when no issue matches the
 * key. Any other failure, such as an unavailable store, is rethrown.
 */
export async function fetchQuirkyIssueBrief(
  issues: IssueReader,
  key: string
): Promise<TrackerBriefDetails | null> {
  try {
    const { issue } = await issues.get({ id: key.trim() })
    return quirkyIssueBriefDetails(issue)
  } catch (error) {
    if (error instanceof IssuesError && error.code === 'not_found') {
      return null
    }
    throw error
  }
}

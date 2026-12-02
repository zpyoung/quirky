import type { TrackerRef } from '../../shared/fork-workstreams/workstream-types'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { TrackerBriefDetails } from './workstream-folder'
import { fetchQuirkyIssueBrief } from './workstream-quirky-issue-brief'

const NOT_FOUND_MESSAGE = /not[ _]?found|404|does not exist/i

/** Ticket text that seeds a new workstream's brief; null when the ticket does not exist. */
export async function fetchTrackerBrief(
  runtime: QuirkyRuntimeService,
  tracker: TrackerRef
): Promise<TrackerBriefDetails | null> {
  try {
    if (tracker.provider === 'jira') {
      const issue = await runtime.jiraGetIssue(tracker.key.trim())
      return issue ? { description: issue.description } : null
    }
    if (tracker.provider === 'linear') {
      const issue = await runtime.linearGetIssue(tracker.key.trim())
      return issue ? { description: issue.description } : null
    }
    if (tracker.provider === 'quirky') {
      return await fetchQuirkyIssueBrief(runtime.requireIssuesService(), tracker.key)
    }
    return {}
  } catch (error) {
    if (error instanceof Error && NOT_FOUND_MESSAGE.test(error.message)) {
      return null
    }
    throw error
  }
}

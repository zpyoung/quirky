import type { IssueKind } from '../issues/issue-types'
import type { TrackerRef } from './workstream-types'

export type PipelineTrackerKindInput = {
  provider?: TrackerRef['provider']
  quirkyKind?: IssueKind | null
  issueType?: string | null
  labels?: readonly string[]
}

export function inferPipelineIssueKind(input: PipelineTrackerKindInput | null): IssueKind | null {
  if (!input || !input.provider) {
    return null
  }
  if (input.provider === 'quirky') {
    return input.quirkyKind ?? 'task'
  }
  if (input.provider === 'jira') {
    return input.issueType?.trim().toLowerCase() === 'bug' ? 'bug' : 'task'
  }
  const hasBugLabel = input.labels?.some((label) => /^bug$/i.test(label.trim())) ?? false
  return hasBugLabel ? 'bug' : 'task'
}

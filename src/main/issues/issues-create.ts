import { IssuesError } from '../../shared/issues/issues-error'
import type { IssueCreateInput } from '../../shared/rpc-contract/issues-params'
import {
  isIssueClosed,
  type IssueActor,
  type IssueCreateResult,
  type IssueLocation
} from '../../shared/issues/issue-types'
import type { IssueWriteScope } from './issue-store'
import { writeActivity } from './issues-activity'
import { findDuplicateMatches } from './issues-duplicates'
import {
  ensureProject,
  readProject,
  takeIssueNumber,
  type ProjectIdentity
} from './issues-projects'
import { addRelation } from './issues-relations'
import { requireIssue } from './issues-row-mapping'
import { insertIssueRow, parseLocationInput } from './issues-writes'

const BUG_HINT = 'Bugs with a location and description are easier to act on.'

/**
 * Files an issue. An agent whose filing matches existing issues gets the matches back and
 * nothing is written, unless it asserts `notDuplicate`, in which case the new issue is related
 * to every match. Humans always save.
 */
export function createIssue(
  scope: IssueWriteScope,
  projectKey: string,
  identity: ProjectIdentity,
  input: IssueCreateInput,
  actor: IssueActor
): IssueCreateResult {
  const title = input.title.trim()
  if (title.length === 0) {
    throw new IssuesError('invalid_argument', 'Title cannot be empty')
  }
  const location: IssueLocation | null = input.location ? parseLocationInput(input.location) : null
  const filedByAgent = actor.kind !== 'human'
  const matches = readProject(scope.db, projectKey)
    ? findDuplicateMatches(scope.db, projectKey, { title, location }, scope.now)
    : []
  if (filedByAgent && !input.notDuplicate && matches.length > 0) {
    return {
      kind: 'duplicates',
      matches: matches.map((issue) => ({
        issue,
        possibleRegression: isIssueClosed(issue.status)
      }))
    }
  }

  ensureProject(scope, projectKey, identity)
  const description = input.description ?? ''
  const uid = insertIssueRow(scope, {
    projectKey,
    number: takeIssueNumber(scope, projectKey),
    kind: input.kind,
    title,
    description,
    status: filedByAgent ? 'triage' : (input.status ?? 'backlog'),
    cancelReason: null,
    priority: input.priority ?? 'none',
    location,
    filedBy: actor,
    labels: input.labels ?? []
  })
  const created = requireIssue(scope.db, uid)
  writeActivity(scope, {
    subjectUid: uid,
    actor,
    type: 'created',
    to: { status: created.status, kind: created.kind, priority: created.priority }
  })
  if (filedByAgent && input.notDuplicate) {
    for (const match of matches) {
      addRelation(scope, created, 'related', match, actor)
    }
  }
  const hint =
    input.kind === 'bug' && (location === null || description.trim().length === 0)
      ? BUG_HINT
      : undefined
  return {
    kind: 'created',
    issue: requireIssue(scope.db, uid),
    similar: matches.map((match) => requireIssue(scope.db, match.uid)),
    ...(hint ? { hint } : {})
  }
}

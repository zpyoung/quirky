import { expect, it } from 'vitest'
import {
  readTrackerItem,
  type TrackerProvider
} from '../../../plugins/project-resources/src/tracker-item'
import {
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from '../../shared/workspace-reference-identity'

const cases: [string, TrackerProvider?][] = [
  ['https://github.com/Acme/App/issues/3'],
  ['https://www.github.com/Acme/App/pull/7/files?w=1#diff'],
  ['https://github.example.com/Acme/App/pull/7'],
  ['https://git.example.com:8443/Acme/App/issues/7'],
  ['https://git.example.com:8443/Acme/App/issues/7', 'github'],
  ['https://gitlab.com/Group/Sub/App/-/merge_requests/4/diffs'],
  ['https://gitlab.com/Group/App/-/work_items/5'],
  ['https://gitlab.example.com/Group/App/-/issues/incident/5'],
  ['https://gitlab.com/Group/App/-/issues/5', 'github'],
  ['https://linear.app/Acme/issue/app-12/fix-the-title'],
  ['https://linear.app/acme/team/APP/active'],
  ['https://acme.atlassian.net/browse/app-12'],
  ['https://acme.atlassian.net/jira/browse/APP-12'],
  ['https://acme.atlassian.net/jira/software/projects/APP/boards/1?selectedIssue=APP-12'],
  ['https://jira.example.com/tracker/browse/APP-12'],
  ['https://github.com/Acme/App/issues/0'],
  ['https://github.com/Acme/App/pulls/7'],
  ['https://github.com/browse/APP-12'],
  ['https://example.com/guide']
]

it.each(cases)('gives %s (%s) the identity Quirky gives a linked item', (url, provider) => {
  let native: string | null
  try {
    native = getWorkspaceReferenceIdentity(parseWorkspaceReferenceUrl(url, provider))
  } catch {
    native = null
  }
  expect(readTrackerItem(new URL(url), provider)?.identity ?? null).toBe(native)
})

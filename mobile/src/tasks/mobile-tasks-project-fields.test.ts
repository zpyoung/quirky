import { describe, expect, it } from 'vitest'
import { translateForMobileLocale, type Translate } from '../i18n/mobile-i18n'
import { projectFieldDisplayLabel, projectFieldValueLabel } from './mobile-tasks-project-fields'
import type { GitHubProjectField, GitHubProjectRow } from './mobile-tasks-view-state-types'

const row: GitHubProjectRow = {
  id: 'project-row',
  itemType: 'ISSUE',
  content: {
    title: 'Example issue',
    number: 1,
    body: null,
    url: null,
    state: 'OPEN',
    isDraft: null,
    repository: 'owner/repo',
    labels: [],
    assignees: [],
    linkedPullRequests: {
      pullRequests: [
        { number: 2, title: 'Example PR', url: 'https://github.com/owner/repo/pull/2' }
      ],
      totalCount: 4
    }
  },
  updatedAt: '2026-12-01T00:00:00Z'
}
const linked: GitHubProjectField = {
  kind: 'field',
  id: 'links',
  dataType: 'LINKED_PULL_REQUESTS',
  name: 'Linked pull requests'
}
const spanish: Translate = (...args) => translateForMobileLocale('es', ...args)

describe('mobile project field labels', () => {
  it('localizes hidden link counts without changing pull request references', () => {
    expect(projectFieldDisplayLabel(row, linked, spanish)).toBe('#2 +3 más')
    expect(
      projectFieldDisplayLabel(
        {
          ...row,
          content: { ...row.content, linkedPullRequests: { pullRequests: [], totalCount: 4 } }
        },
        linked,
        spanish
      )
    ).toBe('+4 más')
  })

  it('distinguishes a missing text field from user-entered text matching the placeholder', () => {
    const text: GitHubProjectField = { kind: 'field', id: 'text', dataType: 'TEXT', name: 'Text' }
    expect(projectFieldValueLabel(row, text)).toBeNull()
    expect(
      projectFieldValueLabel(
        {
          ...row,
          fieldValuesByFieldId: { text: { kind: 'text', fieldId: 'text', text: 'Empty' } }
        },
        text
      )
    ).toBe('Empty')
  })
})

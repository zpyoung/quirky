import { describe, expect, it } from 'vitest'
import {
  taskGitHubWorkItemListSchema,
  taskGitLabWorkItemListSchema,
  taskLinearIssueListSchema,
  taskWorkItemLookupSchema
} from './task-source-search-reply-schema'

import { reads, refuses } from './reply-schema-parse.test-fixture'

const githubRow = {
  id: 'issue:1',
  type: 'issue',
  number: 1,
  title: 'one',
  state: 'open',
  url: '',
  labels: [],
  updatedAt: '2020-01-01T00:00:00.000Z',
  author: null
}

const linearRow = {
  id: 'issue-1',
  identifier: 'ENG-1',
  title: 'A Linear issue',
  url: '',
  state: { name: 'Todo', type: 'unstarted', color: '#000' },
  team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
  labels: [],
  priority: 0,
  updatedAt: '2020-01-01T00:00:00.000Z',
  workspaceId: 'linear-workspace'
}

const without = (row: Record<string, unknown>, member: string) => {
  const { [member]: _dropped, ...rest } = row
  return rest
}

describe('the provider lists require items, and a row requires its labels', () => {
  const github = (items: unknown[]) => reads(taskGitHubWorkItemListSchema, { items })

  it('reads the recorded GitHub search row whole', () => {
    expect(github([githubRow])).toMatchObject({ items: [githubRow] })
  })

  it('reads the recorded GitLab row whole', () => {
    const row = { ...githubRow, id: 'issue:2', number: 2, title: 'two', state: 'opened' }
    expect(reads(taskGitLabWorkItemListSchema, { items: [row] })).toMatchObject({ items: [row] })
  })

  it('keeps a row whether or not its host names a PR to merge first', () => {
    const waiting = {
      ...githubRow,
      type: 'pr',
      baseRefName: 'feature/parent',
      mergeDependency: { number: 37, headRefName: 'feature/parent' }
    }
    const [present, absent, malformed] = github([
      waiting,
      without(waiting, 'mergeDependency'),
      { ...waiting, mergeDependency: 37 }
    ]).items
    expect(present).toMatchObject(waiting)
    expect(absent).not.toHaveProperty('mergeDependency')
    expect(malformed?.mergeDependency).toBeUndefined()
  })

  it('names a list with no items, which the task screen mapped unguarded', () => {
    expect(refuses(taskGitHubWorkItemListSchema, {})).toBe(true)
    expect(refuses(taskGitLabWorkItemListSchema, { error: { type: 'quota' } })).toBe(true)
  })

  it.each([
    {
      title: 'drops a row with no labels, which both label editors filter unguarded',
      sent: [githubRow, without(githubRow, 'labels')],
      kept: [githubRow]
    },
    {
      title: 'drops a row whose labels are not an array, rather than handing filter a string',
      sent: [{ ...githubRow, labels: 'bug' }],
      kept: []
    },
    {
      title: 'drops a non-string label and keeps the row, because every reader compares it as text',
      sent: [{ ...githubRow, labels: ['bug', 7] }],
      kept: [{ labels: ['bug'] }]
    },
    {
      title: 'drops a row that is not an object rather than failing the page',
      sent: [githubRow, 'nope'],
      kept: [githubRow]
    }
  ])('$title', ({ sent, kept }) => {
    expect(github(sent)).toMatchObject({ items: kept })
  })

  it('keeps items alongside an in-band provider error, as the recorded reply does', () => {
    const error = { type: 'not_found', message: 'missing' }
    const reply = { items: [githubRow], error }
    expect(reads(taskGitLabWorkItemListSchema, reply)).toMatchObject({ error })
  })

  it('passes the source banner members through without typing them', () => {
    const banner = { sources: { issues: 'upstream' }, issueSourceFellBack: true }
    expect(reads(taskGitHubWorkItemListSchema, { items: [], ...banner })).toMatchObject(banner)
  })
})

describe('a work-item row preserves author as a tri-state', () => {
  const firstRow = (row: unknown) => reads(taskGitHubWorkItemListSchema, { items: [row] }).items[0]!

  it('keeps an explicit null, which the row renders as "no author"', () => {
    expect(JSON.stringify(firstRow(githubRow))).toContain('"author":null')
  })

  it('keeps absence absent rather than collapsing it to null', () => {
    expect('author' in firstRow(without(githubRow, 'author'))).toBe(false)
  })
})

describe('the Linear issue list takes both shapes the picker has always accepted', () => {
  it.each([
    ['reads a bare array, which linear.searchIssues answers', [linearRow]],
    ['reads an items envelope, which linear.listIssues answers', { items: [linearRow] }],
    ['keeps the rest of the page when one row drops', [linearRow, without(linearRow, 'state')]]
  ])('%s', (_name, reply) => {
    expect(reads(taskLinearIssueListSchema, reply)).toEqual([linearRow])
  })

  // Every one of these members is non-optional on the host's `LinearIssue` and read with no guard
  // by createLinearTask, the reviewer sort (priority) or the picker row.
  it.each([
    ...['id', 'state', 'team', 'priority', 'identifier', 'title', 'url', 'updatedAt', 'labels'].map(
      (member) => [`no ${member}`, without(linearRow, member)] as const
    ),
    [
      'a state with no name',
      { ...linearRow, state: { type: 'unstarted', color: '#000' } }
    ] as const,
    ['a team with no name', { ...linearRow, team: { id: 'team-1', key: 'ENG' } }] as const
  ])('drops an issue with %s', (_name, row) => {
    expect(reads(taskLinearIssueListSchema, [row])).toEqual([])
  })

  it('names a payload that is neither shape, where main threw its own copy', () => {
    expect(refuses(taskLinearIssueListSchema, { issues: [] })).toBe(true)
    expect(refuses(taskLinearIssueListSchema, 'nope')).toBe(true)
    expect(refuses(taskLinearIssueListSchema, null)).toBe(true)
  })
})

describe('a single work-item lookup', () => {
  it('keeps the host null for an item that does not resolve', () => {
    expect(reads(taskWorkItemLookupSchema, null)).toBeNull()
  })

  it('reads the corrected lookup row whole', () => {
    expect(refuses(taskWorkItemLookupSchema, githubRow)).toBe(false)
  })

  // A lookup is one row, so an unreadable one names the reply instead of dropping.
  it('names a lookup row with no labels rather than resolving the paste', () => {
    expect(refuses(taskWorkItemLookupSchema, without(githubRow, 'labels'))).toBe(true)
  })

  it('names a payload that is not an item at all', () => {
    expect(refuses(taskWorkItemLookupSchema, 'twelve')).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import {
  PROJECT_OWNER_TYPE,
  taskProjectAccessibleListSchema,
  taskProjectAssignableUserListSchema,
  taskProjectCommentMutationSchema,
  taskProjectCommentWriteSchema,
  taskProjectIssueTypeListSchema,
  taskProjectLabelListSchema,
  taskProjectMutationStatusSchema,
  taskProjectRefSchema,
  taskProjectRowDetailSchema,
  taskProjectViewListSchema,
  taskProjectViewTableSchema
} from './task-project-board-reply-schema'
import { reads, refuses } from './reply-schema-parse.test-fixture'

const PROJECT = { owner: 'owner', ownerType: 'organization', number: 3, title: 'Board' }

describe('project envelopes', () => {
  it('reads the recorded accessible-project list whole', () => {
    const reply = { ok: true, projects: [{ ...PROJECT, host: 'github.com' }], partialFailures: [] }
    expect(reads(taskProjectAccessibleListSchema, reply)).toEqual(reply)
  })

  it('drops a project row with no title, which the picker search lowercases unguarded', () => {
    const { title: _title, ...noTitle } = PROJECT
    const reply = { ok: true, projects: [PROJECT, noTitle] }
    expect(reads(taskProjectAccessibleListSchema, reply)).toMatchObject({ projects: [PROJECT] })
  })

  it('requires the message the refusal arm is thrown with', () => {
    const reply = { ok: false, error: { type: 'not_found', message: 'gone' } }
    expect(reads(taskProjectAccessibleListSchema, reply)).toMatchObject({
      ok: false,
      error: { message: 'gone' }
    })
  })

  it('refuses an envelope with no ok, which main read as a property access on undefined', () => {
    expect(refuses(taskProjectAccessibleListSchema, { projects: [] })).toBe(true)
    expect(refuses(taskProjectAccessibleListSchema, null)).toBe(true)
  })
})

describe('ownerType is a closed enum', () => {
  const ref = (ownerType: string) => ({ ok: true, owner: 'o', ownerType, number: 3 })

  it('takes both arms the host validates', () => {
    for (const ownerType of PROJECT_OWNER_TYPE) {
      expect(reads(taskProjectRefSchema, ref(ownerType))).toMatchObject({ ownerType })
    }
  })

  it('refuses an arm it does not know, because the value is echoed into listViews params', () => {
    expect(refuses(taskProjectRefSchema, ref('enterprise'))).toBe(true)
  })

  it('drops a project row carrying an unknown ownerType rather than failing the list', () => {
    const known = { owner: 'a', ownerType: 'organization', number: 1, title: 'A' }
    const unknown = { owner: 'b', ownerType: 'enterprise', number: 2, title: 'B' }
    const reply = { ok: true, projects: [known, unknown] }
    expect(reads(taskProjectAccessibleListSchema, reply)).toMatchObject({ projects: [known] })
  })
})

describe('layout stays an open vocabulary', () => {
  it('keeps a view whose layout this build has never heard of', () => {
    const view = { id: 'v1', number: 1, name: 'Timeline', layout: 'TIMELINE_LAYOUT' }
    expect(reads(taskProjectViewListSchema, { ok: true, views: [view] })).toMatchObject({
      views: [{ id: 'v1', layout: 'TIMELINE_LAYOUT' }]
    })
  })

  it('drops a view with no id, which nothing could have selected', () => {
    const reply = { ok: true, views: [{ number: 1, layout: 'TABLE_LAYOUT' }] }
    expect(reads(taskProjectViewListSchema, reply)).toMatchObject({ views: [] })
  })
})

describe('the board table', () => {
  it('reads the recorded table, whose project carries only id/title/number', () => {
    const data = {
      project: { id: 'project-1', title: 'Board', number: 3 },
      selectedView: { id: 'view-1', number: 1, name: 'Table', filter: 'is:open' },
      fields: [],
      rows: []
    }
    expect(refuses(taskProjectViewTableSchema, { ok: true, data })).toBe(false)
  })

  it('refuses a table with no selectedView, which was a read on undefined', () => {
    const reply = { ok: true, data: { project: { id: 'p' }, rows: [] } }
    expect(refuses(taskProjectViewTableSchema, reply)).toBe(true)
  })
})

describe('the row detail pane preserves reviewDecision as a tri-state', () => {
  const detail = (item: unknown) =>
    reads(taskProjectRowDetailSchema, { ok: true, details: { item } })

  it('keeps an explicit null', () => {
    const data = detail({ reviewDecision: null })
    expect(data).toMatchObject({ details: { item: { reviewDecision: null } } })
    // JSON drops an absent key and keeps an explicit null, which is the whole distinction here.
    expect(JSON.stringify(data)).toContain('"reviewDecision":null')
  })

  it('keeps absence absent rather than collapsing it to null', () => {
    expect(JSON.stringify(detail({ labels: [] }))).not.toContain('reviewDecision')
  })

  it('keeps a decision the host reports', () => {
    expect(detail({ reviewDecision: 'APPROVED' })).toMatchObject({
      details: { item: { reviewDecision: 'APPROVED' } }
    })
  })
})

describe('the guarded reads require nothing but the container', () => {
  it('accepts a label list with no ok and no labels, which main read as a refusal', () => {
    expect(refuses(taskProjectLabelListSchema, {})).toBe(false)
    expect(refuses(taskProjectLabelListSchema, null)).toBe(true)
  })

  it('drops a non-string label rather than failing the picker', () => {
    const reply = { ok: true, labels: ['bug', 7] }
    expect(reads(taskProjectLabelListSchema, reply)).toMatchObject({ labels: ['bug'] })
  })

  it('drops an issue type with no id, which the write could not have sent', () => {
    const reply = { ok: true, types: [{ id: 'type-1', name: 'Bug' }, { name: 'Task' }] }
    expect(reads(taskProjectIssueTypeListSchema, reply)).toMatchObject({
      types: [{ id: 'type-1', name: 'Bug' }]
    })
  })

  it('names the b2 seed null reply instead of reading .ok off it', () => {
    expect(refuses(taskProjectMutationStatusSchema, null)).toBe(true)
    expect(refuses(taskProjectMutationStatusSchema, { ok: true })).toBe(false)
  })
})

describe('the comment replies', () => {
  const write = (comment: object) => reads(taskProjectCommentWriteSchema, { ok: true, comment })

  it('keeps the recorded numeric comment id', () => {
    const comment = { id: 906, author: 'You', body: 'a project comment' }
    expect(write(comment)).toMatchObject({ comment: { id: 906 } })
  })

  it('drops a comment with no id rather than appending an unkeyed row', () => {
    expect(write({ body: 'hi' })).toEqual({ ok: true })
  })

  it.each([
    ['keeps a bare-string error, which both mutation call sites branch on', 'nope'],
    ['keeps an enveloped error too', { message: 'nope' }]
  ])('%s', (_name, error) => {
    expect(reads(taskProjectCommentMutationSchema, { ok: false, error })).toMatchObject({
      ok: false,
      error
    })
  })
})

// A row the pane would have crashed on drops here; no recorded reply carries these non-empty, so
// these are the only observations of it.
describe('the detail collections are the shared entity rows', () => {
  const details = (value: Record<string, unknown>) =>
    reads(taskProjectRowDetailSchema, { ok: true, details: value })

  it.each([
    {
      title: 'drops a comment with no body, which the thread renders unguarded',
      sent: { comments: [{ id: 1, body: 'kept' }, { id: 2 }] },
      kept: { comments: [{ id: 1, body: 'kept' }] }
    },
    {
      title: 'drops a reviewer with no login, which the merge reads as `login.trim()`',
      sent: { item: { reviewRequests: [{ login: 'octocat' }, { name: 'nobody' }] } },
      kept: { item: { reviewRequests: [{ login: 'octocat' }] } }
    },
    {
      title: 'drops a review with no login',
      sent: { item: { latestReviews: [{ state: 'APPROVED' }] } },
      kept: { item: { latestReviews: [] } }
    },
    {
      title: 'drops a check with no name',
      sent: { checks: [{ name: 'build', status: 'COMPLETED' }, { status: 'QUEUED' }] },
      kept: { checks: [{ name: 'build', status: 'COMPLETED' }] }
    },
    {
      title: 'drops a file with no path, which no expansion or comment anchor could match',
      sent: { files: [{ path: 'a.ts' }, { additions: 3 }] },
      kept: { files: [{ path: 'a.ts' }] }
    }
  ])('$title', ({ sent, kept }) => {
    expect(details(sent)).toMatchObject({ details: kept })
  })

  it('keeps a reviewer row null name and avatar rather than collapsing them', () => {
    const data = details({
      item: { reviewRequests: [{ login: 'octocat', name: null, avatarUrl: null }] }
    })
    expect(JSON.stringify(data)).toContain('"name":null')
    expect(JSON.stringify(data)).toContain('"avatarUrl":null')
  })

  it('keeps an empty collection, which is what every recorded detail reply carries', () => {
    const empty = { comments: [], checks: [], files: [], item: { reviewRequests: [] } }
    expect(refuses(taskProjectRowDetailSchema, { ok: true, details: empty })).toBe(false)
  })

  it('drops an assignable user with no login and keeps the rest of the row', () => {
    const octocat = { login: 'octocat', name: null, avatarUrl: null }
    const reply = { ok: true, users: [octocat, { name: 'nobody' }] }
    expect(reads(taskProjectAssignableUserListSchema, reply)).toMatchObject({ users: [octocat] })
  })
})

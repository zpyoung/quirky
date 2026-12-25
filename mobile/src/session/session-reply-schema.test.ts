import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  clipboardImagePathSchema,
  clipboardImageUnreadReplySchema,
  clipboardImageUploadSlotSchema
} from './clipboard-image-reply-schema'
import {
  branchCompareProjectionSchema,
  reviewGitDiffSchema,
  reviewGitMutationSchema,
  reviewWorktreeMetadataSchema
} from './diff-review-reply-schema'
import {
  githubPrMutationConfirmationSchema,
  githubPrMutationStatusSchemas
} from './github-pr-mutation-reply-schema'
import {
  githubPrForBranchSchema,
  githubPrRepoSlugSchema,
  githubWorkItemDetailsSchema,
  hostedReviewForBranchSchema
} from './github-pr-read-reply-schema'
import { prChecksSchema } from './github-pr-entity-reply-schema'
import {
  reviewCreatedTerminalSchema,
  reviewTerminalSendAcceptedSchema,
  reviewTerminalTabsSchema
} from './review-terminal-reply-schema'
import {
  aiVaultResumePreparationSchema,
  browserTabCreatedSchema,
  fileTapOpenedSchema
} from './session-launch-reply-schema'
import {
  detectedAgentsSchema,
  markdownTabDocumentSchema,
  runtimeRepoListSchema,
  sessionTerminalInventorySchema,
  sessionWorktreeRecordSchema,
  terminalQuickCommandsSchema,
  workspaceFilePathsSchema
} from './session-read-reply-schema'
import { sessionCreatedTerminalTabSchema } from './session-write-reply-schema'

// A member read unguarded is required, a compared arm set degrades, differing arms are variants.

function reads<T>(schema: z.ZodType<T, unknown>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new Error(`expected a readable reply: ${parsed.error.message}`)
  }
  return parsed.data
}

function refuses(schema: z.ZodType<unknown, unknown>, value: unknown): boolean {
  return !schema.safeParse(value).success
}

function expectRefused(schema: z.ZodType<unknown, unknown>, ...values: unknown[]): void {
  expect(values.filter((value) => !refuses(schema, value))).toEqual([])
}

describe('required members', () => {
  it('requires the upload slot the chunk loop is addressed to', () => {
    expect(reads(clipboardImageUploadSlotSchema, { uploadId: 'u-1' }).uploadId).toBe('u-1')
    expectRefused(clipboardImageUploadSlotSchema, {}, { uploadId: 7 }, null)
  })

  it('requires the commit path to be a string', () => {
    expect(reads(clipboardImagePathSchema, '/tmp/a.png')).toBe('/tmp/a.png')
    expectRefused(clipboardImagePathSchema, { path: '/tmp/a.png' }, undefined)
  })

  it('reads the two clipboard legs whose body nothing reads', () => {
    expect(refuses(clipboardImageUnreadReplySchema, undefined)).toBe(false)
    expect(refuses(clipboardImageUnreadReplySchema, 'anything')).toBe(false)
    expect(refuses(reviewGitMutationSchema, null)).toBe(false)
  })

  it('requires a created terminal to name the handle the prompt is sent to', () => {
    const tab = { id: 'tab-1', type: 'terminal', title: 'codex', terminal: 'terminal-1' }
    expect(reads(reviewCreatedTerminalSchema, { tab }).terminal).toBe('terminal-1')
    expectRefused(
      reviewCreatedTerminalSchema,
      {},
      { tab: { ...tab, terminal: '' } },
      { tab: { ...tab, id: '' } }
    )
  })

  it('requires the strip to be able to address the tab a New Tab create seated', () => {
    const tab = { id: 'tab-9', type: 'terminal', title: 'codex', terminal: 'terminal-9' }
    const created = reads(sessionCreatedTerminalTabSchema, { tab })
    expect(created.id).toBe('tab-9')
    expect(created.terminal).toBe('terminal-9')
    expectRefused(sessionCreatedTerminalTabSchema, {}, { tab: { ...tab, id: '' } })
    // A create that answered some other tab kind would be spread into the strip as a terminal.
    expect(refuses(sessionCreatedTerminalTabSchema, { tab: { ...tab, type: 'markdown' } })).toBe(
      true
    )
  })

  it('keeps a created tab whose handle has not been assigned yet, and passes newer members through', () => {
    const tab = { id: 'tab-9', type: 'terminal', terminal: null, status: 'pending-handle' }
    const created = reads(sessionCreatedTerminalTabSchema, { tab })
    expect(created.terminal).toBeNull()
    expect(created.title).toBeUndefined()
    expect(created.status).toBe('pending-handle')
    // Main guarded each of these, so an unreadable one drops to the guard rather than refusing.
    const salvaged = reads(sessionCreatedTerminalTabSchema, {
      tab: { ...tab, title: 7, terminal: 3 }
    })
    expect(salvaged.title).toBeUndefined()
    expect(salvaged.terminal).toBeUndefined()
  })

  it('requires the tab list the send sheet renders, and drops the rows it cannot address', () => {
    const tabs = reads(reviewTerminalTabsSchema, {
      tabs: [
        { id: 'tab-1', type: 'terminal', terminal: 'terminal-1' },
        { id: 'tab-2', type: 'markdown', title: 'notes.md' },
        { id: 'tab-3', type: 'terminal' }
      ]
    })
    expect(tabs).toEqual([{ id: 'tab-1', terminal: 'terminal-1', title: 'Terminal' }])
    expectRefused(reviewTerminalTabsSchema, {}, { tabs: 'none' })
  })

  it('requires the three compare members every summary line reads', () => {
    const summary = { baseRef: 'origin/main', compareRef: 'feature', changedFiles: 2 }
    expect(reads(branchCompareProjectionSchema, { summary, entries: [] }).summary.baseRef).toBe(
      'origin/main'
    )
    for (const missing of ['baseRef', 'compareRef', 'changedFiles']) {
      const partial = { ...summary, [missing]: undefined }
      expectRefused(branchCompareProjectionSchema, { summary: partial, entries: [] })
    }
    expectRefused(branchCompareProjectionSchema, { summary }, { summary, entries: {} })
  })

  it('requires each committed change to have a path and a status it can draw', () => {
    const summary = { baseRef: 'origin/main', compareRef: 'feature', changedFiles: 1 }
    const compare = reads(branchCompareProjectionSchema, {
      summary,
      entries: [
        { path: 'a.ts', status: 'modified' },
        { path: '', status: 'modified' },
        { path: 'b.ts', status: 'untracked' },
        { path: 'c.ts' }
      ]
    })
    expect(compare.entries.map((entry) => entry.path)).toEqual(['a.ts'])
  })

  it('requires the three members a markdown tab publishes into its ready state', () => {
    const doc = { content: '# hi', version: 'v1', isDirty: false }
    expect(reads(markdownTabDocumentSchema, doc).version).toBe('v1')
    for (const missing of ['content', 'version', 'isDirty']) {
      const partial: Record<string, unknown> = { ...doc }
      delete partial[missing]
      expectRefused(markdownTabDocumentSchema, partial)
    }
    expect(reads(markdownTabDocumentSchema, { ...doc, editable: 'yes' }).editable).toBeUndefined()
  })

  it('requires the terminal inventory to be a list of handles', () => {
    const inventory = reads(sessionTerminalInventorySchema, {
      terminals: [{ handle: 'h1', title: 'One' }, { title: 'no handle' }]
    })
    expect(inventory.terminals).toEqual([{ handle: 'h1', title: 'One' }])
    expectRefused(sessionTerminalInventorySchema, {}, { terminals: null })
  })

  it('requires the repo list, and keeps only rows a worktree can be matched against', () => {
    expect(
      reads(runtimeRepoListSchema, {
        repos: [{ id: 'repo-1', connectionId: null }, { path: '/x' }]
      })
    ).toEqual([{ id: 'repo-1', connectionId: null }])
    expectRefused(runtimeRepoListSchema, {}, { repos: 'one' })
  })

  it('requires detected agents to be an array the loader can spread', () => {
    expect(reads(detectedAgentsSchema, ['codex', 'claude'])).toEqual(['codex', 'claude'])
    expectRefused(detectedAgentsSchema, 'codex', null)
  })

  it('requires files to be a list when present, and reads absence as no suggestions', () => {
    expect(reads(workspaceFilePathsSchema, { files: [{ relativePath: 'a.ts' }, {}] })).toEqual([
      'a.ts'
    ])
    expect(reads(workspaceFilePathsSchema, {})).toEqual([])
    expect(refuses(workspaceFilePathsSchema, { files: 'a.ts' })).toBe(false)
    expect(reads(workspaceFilePathsSchema, { files: 'a.ts' })).toEqual([])
  })

  it('requires the open verdict the tap routes on', () => {
    expect(reads(fileTapOpenedSchema, { opened: true }).opened).toBe(true)
    expectRefused(fileTapOpenedSchema, {}, { opened: 1 })
  })

  it('requires the browser tab payload but not the page id inside it', () => {
    expect(reads(browserTabCreatedSchema, { browserPageId: 'p1' }).browserPageId).toBe('p1')
    expect(reads(browserTabCreatedSchema, {}).browserPageId).toBeUndefined()
    expectRefused(browserTabCreatedSchema, null)
  })

  it('reads the resume repin through its guards, absence included', () => {
    expect(reads(aiVaultResumePreparationSchema, null)).toBeNull()
    expect(reads(aiVaultResumePreparationSchema, undefined)).toBeUndefined()
    expect(
      reads(aiVaultResumePreparationSchema, { useRealCodexHome: true })?.useRealCodexHome
    ).toBe(true)
    expectRefused(aiVaultResumePreparationSchema, 'repinned')
  })

  it('reads a worktree record it cannot parse as no record, the way main did', () => {
    expect(reads(sessionWorktreeRecordSchema, { worktree: 'gone' })).toBeUndefined()
    expect(reads(sessionWorktreeRecordSchema, {})).toBeUndefined()
    expect(
      reads(sessionWorktreeRecordSchema, { worktree: { displayName: 'wt' } })?.displayName
    ).toBe('wt')
    expectRefused(sessionWorktreeRecordSchema, 7)
  })

  it('reads the quick-command member through the container, and refuses a bare reply', () => {
    expect(reads(terminalQuickCommandsSchema, { terminalQuickCommands: [] })).toEqual([])
    expect(reads(terminalQuickCommandsSchema, null)).toBeUndefined()
    expectRefused(terminalQuickCommandsSchema, 'commands')
  })

  it('requires the review notes container but neither member inside it', () => {
    expect(reads(reviewWorktreeMetadataSchema, {})).toEqual({
      diffComments: undefined,
      mobileDiffReview: undefined
    })
    expect(
      reads(reviewWorktreeMetadataSchema, { worktree: { diffComments: [1] } }).diffComments
    ).toEqual([1])
    expectRefused(reviewWorktreeMetadataSchema, null)
  })
})

describe('degrading arm sets', () => {
  const review = { provider: 'github', number: 7 }

  it.each([
    ['check status', 'status', 'success', 'flaky', 'pending'],
    ['mergeable state', 'mergeable', 'CONFLICTING', 'BEHIND', 'UNKNOWN']
  ] as const)(
    'reads a known %s, degrades one it does not know, and defaults absence',
    (_name, member, known, unknown, fallback) => {
      const read = (value: object) => reads(hostedReviewForBranchSchema, value)?.[member]
      expect(read({ ...review, [member]: known })).toBe(known)
      expect(read({ ...review, [member]: unknown })).toBe(fallback)
      expect(read(review)).toBe(fallback)
    }
  )

  it('reads a provider it does not know as no review rather than as an arm', () => {
    expect(reads(hostedReviewForBranchSchema, { provider: 'gitlab', number: 3 })?.provider).toBe(
      'gitlab'
    )
    expect(reads(hostedReviewForBranchSchema, { provider: 'codeberg', number: 3 })).toBeNull()
    expect(reads(hostedReviewForBranchSchema, { number: 3 })).toBeNull()
    expect(reads(hostedReviewForBranchSchema, null)).toBeNull()
  })

  // `openEnum` alone would refuse a non-string where the conservative arm is wanted.
  it.each([
    ['check status', 'status', [3, null], 'pending'],
    ['mergeable state', 'mergeable', [3], 'UNKNOWN']
  ] as const)(
    'degrades a non-string %s rather than refusing the review',
    (_name, member, values, fallback) => {
      for (const value of values) {
        const read = reads(hostedReviewForBranchSchema, { ...review, [member]: value })
        expect(read?.[member]).toBe(fallback)
      }
    }
  )

  it('degrades a non-string PR checksStatus to pending rather than refusing the PR', () => {
    const found = reads(githubPrForBranchSchema, {
      kind: 'found',
      pr: { number: 4, state: 'open', checksStatus: 3 }
    })
    expect(found?.kind === 'found' && found.pr.checksStatus).toBe('pending')
  })

  it('reads a known compare status, degrades one it does not know, and defaults absence', () => {
    const base = { baseRef: 'origin/main', compareRef: 'feature', changedFiles: 0 }
    const read = (status?: unknown) =>
      reads(branchCompareProjectionSchema, {
        summary: status === undefined ? base : { ...base, status },
        entries: []
      }).summary.status
    expect(read('ready')).toBe('ready')
    expect(read('shallow-base')).toBe('error')
    expect(read()).toBe('error')
  })
})

// A dropped row is honest where defaulting would invent a status the host never sent.
describe('closed arm sets drop rather than default', () => {
  it('drops a check row whose status is an arm the icon cannot draw', () => {
    const rows = reads(prChecksSchema, [
      { name: 'ci', status: 'completed', conclusion: 'success' },
      { name: 'drift', status: 'paused' },
      { name: 'lint', status: 'in_progress' }
    ])
    expect(rows.map((row) => row.name)).toEqual(['ci', 'lint'])
  })

  it('drops a committed change whose status is an arm no badge covers', () => {
    const projection = reads(branchCompareProjectionSchema, {
      summary: { baseRef: 'origin/main', compareRef: 'feature', changedFiles: 2 },
      entries: [
        { path: 'a.ts', status: 'modified' },
        { path: 'b.ts', status: 'teleported' }
      ]
    })
    expect(projection.entries.map((entry) => entry.path)).toEqual(['a.ts'])
  })

  it('refuses a diff whose kind names no arm the screen can render', () => {
    expectRefused(reviewGitDiffSchema, { kind: 'lfs-pointer' })
  })

  it('drops a checks summary whose state is an arm the header cannot colour', () => {
    const details = reads(githubWorkItemDetailsSchema, {
      item: {
        id: 'i-1',
        number: 7,
        type: 'pr',
        state: 'open',
        checksSummary: { state: 'stalled', total: 3, failed: 1 }
      }
    })
    expect(details?.item.checksSummary).toBeUndefined()
  })

  it('drops a reaction whose content is an arm with no emoji to draw', () => {
    const details = reads(githubWorkItemDetailsSchema, {
      item: { id: 'i-1', number: 7, type: 'pr', state: 'open' },
      comments: [
        {
          id: 1,
          reactions: [
            { content: '+1', count: 2 },
            { content: 'party', count: 9 }
          ]
        }
      ]
    })
    expect(details?.comments[0]?.reactions).toEqual([{ content: '+1', count: 2 }])
  })
})

// `null` is GitHub answering no; `undefined` is a host that doesn't carry the member.
describe('tri-state flags keep an explicit null', () => {
  const review = { provider: 'github', number: 7 }
  const pr = { number: 7, state: 'open' }

  it('keeps a null autoMergeAllowed on the branch review and drops a non-boolean', () => {
    expect(
      reads(hostedReviewForBranchSchema, { ...review, autoMergeAllowed: null })?.autoMergeAllowed
    ).toBeNull()
    expect(
      reads(hostedReviewForBranchSchema, { ...review, autoMergeAllowed: false })?.autoMergeAllowed
    ).toBe(false)
    expect(
      reads(hostedReviewForBranchSchema, { ...review, autoMergeAllowed: 'no' })?.autoMergeAllowed
    ).toBeUndefined()
    expect(reads(hostedReviewForBranchSchema, review)?.autoMergeAllowed).toBeUndefined()
  })

  it('keeps a null autoMergeAllowed and mergeQueueRequired on the PR and drops a non-boolean', () => {
    const readsPr = (value: unknown) => {
      const found = reads(githubPrForBranchSchema, { kind: 'found', pr: value })
      return found.kind === 'found' ? found.pr : null
    }
    const nulled = readsPr({ ...pr, autoMergeAllowed: null, mergeQueueRequired: null })
    expect(nulled?.autoMergeAllowed).toBeNull()
    expect(nulled?.mergeQueueRequired).toBeNull()
    const bad = readsPr({ ...pr, autoMergeAllowed: 'no', mergeQueueRequired: 1 })
    expect(bad?.autoMergeAllowed).toBeUndefined()
    expect(bad?.mergeQueueRequired).toBeUndefined()
    expect(readsPr(pr)?.mergeQueueRequired).toBeUndefined()
  })

  it('reads the PR to merge first, and none from an older host or a partial one', () => {
    const readsPr = (value: unknown) => {
      const found = reads(githubPrForBranchSchema, { kind: 'found', pr: value })
      return found?.kind === 'found' ? found.pr : null
    }
    const mergeDependency = { number: 37, headRefName: 'feature/parent' }
    expect(readsPr({ ...pr, baseRefName: 'feature/parent', mergeDependency })).toMatchObject({
      baseRefName: 'feature/parent',
      mergeDependency
    })
    expect(readsPr(pr)).not.toHaveProperty('mergeDependency')
    expect(readsPr({ ...pr, mergeDependency: { number: 37 } })).not.toHaveProperty(
      'mergeDependency'
    )
  })
})

describe('declared variants', () => {
  const [envelopeSchema, voidSchema] = githubPrMutationStatusSchemas

  it('reads a mutation envelope as the status it is', () => {
    expect(reads(envelopeSchema, { ok: false, error: 'nope' })).toEqual({
      structured: true,
      ok: false,
      error: 'nope'
    })
    expect(reads(envelopeSchema, { ok: true })).toEqual({
      structured: true,
      ok: true,
      error: undefined
    })
  })

  it('refuses the envelope arm for a reply with no ok member, which the void arm takes', () => {
    expectRefused(envelopeSchema, { error: 'nope' }, [])
    expect(reads(voidSchema, { error: 'nope' })).toEqual({ structured: false })
    expect(reads(voidSchema, undefined)).toEqual({ structured: false })
  })

  it('requires the confirmation mutations to answer a boolean', () => {
    expect(reads(githubPrMutationConfirmationSchema, true)).toBe(true)
    expect(reads(githubPrMutationConfirmationSchema, false)).toBe(false)
    expectRefused(githubPrMutationConfirmationSchema, undefined, { ok: true })
  })

  it('reads each file-diff arm and refuses a kind the screen cannot render', () => {
    expect(
      reads(reviewGitDiffSchema, { kind: 'text', originalContent: 'a', modifiedContent: 'b' })
    ).toEqual({ kind: 'text', originalContent: 'a', modifiedContent: 'b' })
    expect(reads(reviewGitDiffSchema, { kind: 'binary' })).toEqual({ kind: 'binary' })
    expect(reads(reviewGitDiffSchema, { kind: 'too-large', byteLength: 2048 })).toEqual({
      kind: 'too-large',
      byteLength: 2048
    })
    expectRefused(reviewGitDiffSchema, { kind: 'unknown' }, { kind: 'text', originalContent: 'a' })
  })

  it('reads each branch-lookup outcome arm, legacy and classified alike', () => {
    expect(reads(githubPrForBranchSchema, { kind: 'no-pr' })).toBeNull()
    expect(reads(githubPrForBranchSchema, null)).toBeNull()
    const upstream = reads(githubPrForBranchSchema, {
      kind: 'upstream-error',
      message: 'rate limited'
    })
    expect(upstream?.kind === 'upstream-error' && upstream.message).toBe('rate limited')
    const classified = reads(githubPrForBranchSchema, {
      kind: 'found',
      pr: { number: 4, state: 'open' }
    })
    expect(classified?.kind === 'found' && classified.pr.number).toBe(4)
    const legacy = reads(githubPrForBranchSchema, { number: 9, state: 'merged' })
    expect(legacy?.kind === 'found' && legacy.pr.state).toBe('merged')
    expectRefused(githubPrForBranchSchema, { number: 9 })
  })

  it('reads the repo slug, and null for a repo with no GitHub remote', () => {
    expect(reads(githubPrRepoSlugSchema, { owner: 'o', repo: 'r', host: 'gh.test' })).toEqual({
      owner: 'o',
      repo: 'r',
      host: 'gh.test'
    })
    expect(reads(githubPrRepoSlugSchema, { owner: 'o', repo: 'r', host: '' })).toEqual({
      owner: 'o',
      repo: 'r'
    })
    expect(reads(githubPrRepoSlugSchema, null)).toBeNull()
    expectRefused(githubPrRepoSlugSchema, { owner: 'o' })
  })

  // Unlike the plain terminal-send envelope, an absent verdict reads as delivered here.
  it('reads a review terminal send as delivered unless the runtime said otherwise', () => {
    expect(reads(reviewTerminalSendAcceptedSchema, { send: { accepted: false } })).toBe(false)
    expect(reads(reviewTerminalSendAcceptedSchema, {})).toBe(true)
    expectRefused(reviewTerminalSendAcceptedSchema, null)
  })
})

describe('a newer host is not refused', () => {
  it('passes members no reader knows straight through', () => {
    const doc = reads(markdownTabDocumentSchema, {
      content: 'c',
      version: 'v',
      isDirty: false,
      collaborators: ['a'],
      revisionKind: 'crdt'
    })
    expect(doc.collaborators).toEqual(['a'])
    const slot = reads(clipboardImageUploadSlotSchema, { uploadId: 'u', resumeToken: 'r' })
    expect(slot.resumeToken).toBe('r')
    const inventory = reads(sessionTerminalInventorySchema, {
      terminals: [{ handle: 'h', pane: 'split' }],
      layoutVersion: 3
    })
    expect(inventory.layoutVersion).toBe(3)
  })
})

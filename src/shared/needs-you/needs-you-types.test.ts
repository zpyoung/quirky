import { describe, expect, it } from 'vitest'
import type { InboxItem, InboxItemKind, InboxItemState } from '../avatar/avatar-types'
import {
  CHAT_PROMPT_APPROVAL_SOURCE_KIND,
  countNeedsYou,
  needsYouItemView,
  worktreeKeysWaiting,
  type NeedsYouAnswerShape,
  type NeedsYouGroup
} from './needs-you-types'

function item(overrides: Partial<InboxItem> & Pick<InboxItem, 'kind'>): InboxItem {
  return {
    id: `itm_${overrides.kind}`,
    hostId: 'local',
    remoteItemId: null,
    source: { kind: overrides.kind, id: 'source_1' },
    originalText: 'words',
    floor: null,
    blocked: false,
    informational: false,
    holdKey: `${overrides.kind}:key`,
    directNotice: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides
  }
}

const KIND_TABLE: [InboxItemKind, NeedsYouGroup, NeedsYouAnswerShape][] = [
  ['ask', 'blocking', 'options'],
  ['workstream-decision', 'blocking', 'options'],
  ['workstream-escalation', 'blocking', 'options'],
  ['heimdall-approval', 'blocking', 'approve-reject'],
  ['heimdall-escalation', 'blocking', 'options'],
  ['loop-needs-you', 'blocking', 'options'],
  ['loop-paused', 'blocking', 'options'],
  ['loop-cap', 'blocking', 'options'],
  ['reopened', 'blocking', 'options'],
  ['approval', 'blocking', 'approve-reject'],
  ['permission', 'blocking', 'none'],
  ['failed', 'update', 'none'],
  ['finished', 'update', 'none'],
  ['agent-finished', 'update', 'none'],
  ['ci-failing', 'update', 'none'],
  ['pr-ready', 'update', 'none'],
  ['pr-merged', 'update', 'none']
]

describe('needsYouItemView', () => {
  it.each(KIND_TABLE)('puts %s in %s with the %s answer shape', (kind, group, shape) => {
    expect(needsYouItemView(item({ kind }))).toMatchObject({ group, answerShape: shape })
  })

  it('reads a chat prompt by what it can offer: allow or deny, options, or only its chat', () => {
    const options = [{ id: 'allow', label: 'Allow once' }]

    const approval = needsYouItemView(
      item({
        kind: 'chat-prompt',
        source: { kind: CHAT_PROMPT_APPROVAL_SOURCE_KIND, id: 's1' },
        answerOptions: options
      })
    )
    const question = needsYouItemView(
      item({
        kind: 'chat-prompt',
        source: { kind: 'chat-question', id: 's1' },
        answerOptions: options
      })
    )
    const discoveryStep = needsYouItemView(item({ kind: 'chat-prompt' }))

    expect(approval.answerShape).toBe('allow-deny')
    expect(question.answerShape).toBe('options')
    expect(discoveryStep.answerShape).toBe('none')
  })

  it('counts every open blocking item, and starts its wait at creation', () => {
    const counted: [InboxItemState, boolean][] = [
      ['direct', true],
      ['batched', true],
      ['delivered-direct', true],
      ['held', true],
      ['settled', false],
      ['resolved', false]
    ]

    for (const [state, expected] of counted) {
      expect(needsYouItemView(item({ kind: 'loop-cap', state })).counted, state).toBe(expected)
    }
    expect(needsYouItemView(item({ kind: 'ci-failing' })).counted).toBe(false)
    expect(needsYouItemView(item({ kind: 'loop-cap', createdAt: 5_000 })).waitStartAt).toBe(5_000)
  })

  it('dates an update from when its event happened, never later than it arrived', () => {
    const update = { kind: 'agent-finished' as const, informational: true, createdAt: 90_000 }
    expect(needsYouItemView(item({ ...update, occurredAt: 20_000 })).waitStartAt).toBe(20_000)
    expect(needsYouItemView(item({ ...update, occurredAt: 95_000 })).waitStartAt).toBe(90_000)
    expect(needsYouItemView(item({ ...update, occurredAt: Number.NaN })).waitStartAt).toBe(90_000)
  })
})

describe('countNeedsYou and worktreeKeysWaiting', () => {
  const items = [
    item({
      kind: 'permission',
      id: 'a',
      source: { kind: 'permission', id: 'p', worktreeId: 'wt_a' }
    }),
    item({
      kind: 'ask',
      id: 'b',
      source: { kind: 'ask', id: 'q', worktreeId: 'wt_source' },
      origin: {
        projectLabel: null,
        workspaceLabel: 'invoice',
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder_b',
        paneKey: null,
        workstreamId: null,
        workstreamLabel: null,
        loopLabel: null,
        agentLabel: null
      }
    }),
    item({
      kind: 'loop-cap',
      id: 'c',
      state: 'held',
      source: { kind: 'loop', id: 'l', worktreeId: 'wt_c' }
    }),
    item({ kind: 'ci-failing', id: 'd', source: { kind: 'ci', id: 'r', worktreeId: 'wt_d' } })
  ].map(needsYouItemView)

  it('counts all open blocking items, including held questions, but never updates', () => {
    expect(countNeedsYou(items)).toBe(3)
  })

  it('names the worktrees and folders those items wait in, preferring the origin', () => {
    expect(worktreeKeysWaiting(items)).toEqual(new Set(['wt_a', 'folder_b', 'wt_c']))
  })
})

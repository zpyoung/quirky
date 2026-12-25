import { describe, expect, it } from 'vitest'
import {
  INBOX_ITEM_KIND_VALUES,
  type InboxItemInput,
  type InboxItemOrigin
} from '../../../src/shared/avatar/avatar-types'
import { deliveryNote, originParts } from './needs-you-item-text'

const NO_NAMES: InboxItemOrigin = {
  projectLabel: null,
  workspaceLabel: null,
  workspaceKind: null,
  worktreeId: null,
  paneKey: null,
  workstreamId: null,
  workstreamLabel: null,
  loopLabel: null,
  agentLabel: null
}

const CLEANUP: InboxItemInput = {
  kind: 'approval',
  source: { kind: 'ask', id: 'ask_287c7c80-2438-45c7-b6b7-20c621548a41' },
  originalText: 'The avatar wants to: Remove these 23 merged worktrees from Quirky and git',
  floor: null,
  blocked: true,
  informational: false,
  holdKey: 'approval:local:ask_287c7c80-2438-45c7-b6b7-20c621548a41',
  directNotice: null,
  origin: { ...NO_NAMES, agentLabel: 'The avatar' }
}

describe('phone origin names', () => {
  it('names the round 22 cleanup approval without inventing a workspace', () => {
    expect(originParts(CLEANUP)).toEqual(['The avatar'])
  })

  it.each(INBOX_ITEM_KIND_VALUES)('never uses routing ids for an unnamed %s item', (kind) => {
    const item: InboxItemInput = {
      ...CLEANUP,
      kind,
      source: {
        kind,
        id: CLEANUP.source.id,
        worktreeId: '47a68e95-9d8e-4032-b297-4413f9dafb7e',
        workstreamId: 'ws_287c7c80'
      },
      origin: undefined
    }
    for (const origin of [undefined, NO_NAMES, { ...NO_NAMES, workspaceLabel: '  ' }]) {
      const parts = originParts({ ...item, origin })
      expect(parts).toHaveLength(1)
      expect(parts[0]).toMatch(/[A-Za-z]/)
      expect(parts.join(' ')).not.toMatch(/ask_|ws_|47a68e95/)
    }
  })

  it('keeps the week-muted question attributed to its known workspace and project', () => {
    expect(
      originParts({
        ...CLEANUP,
        kind: 'ask',
        origin: {
          ...NO_NAMES,
          workspaceLabel: 'week-muted',
          projectLabel: 'workday-digest-web',
          agentLabel: 'Show muted repositories'
        }
      })
    ).toEqual(['week-muted', 'Show muted repositories', 'workday-digest-web'])
  })

  it('promotes a project when it is the only name, and keeps named workstreams and loops', () => {
    expect(originParts({ ...CLEANUP, origin: { ...NO_NAMES, projectLabel: 'Digest' } })).toEqual([
      'Digest'
    ])
    expect(
      originParts({
        ...CLEANUP,
        origin: {
          ...NO_NAMES,
          workstreamLabel: 'Mute a repository for a while',
          agentLabel: 'Claude'
        }
      })
    ).toEqual(['Mute a repository for a while', 'Claude'])
    expect(
      originParts({ ...CLEANUP, origin: { ...NO_NAMES, loopLabel: 'Review digest' } })
    ).toEqual(['Review digest'])
  })
})

describe('answer delivery note', () => {
  const answered = {
    resolution: { by: 'you' as const, at: 1 },
    origin: { ...NO_NAMES, workspaceLabel: 'Issues' }
  }

  it('speaks only while the answer is waiting, never for unconfirmed or an older host', () => {
    expect(deliveryNote({ ...answered, answerDelivery: 'pending' })).toBe(
      'Sent. Waiting for Issues to pick it up.'
    )
    for (const answerDelivery of ['acknowledged', 'unconfirmed', undefined] as const) {
      expect(deliveryNote({ ...answered, answerDelivery })).toBeNull()
    }
  })
})

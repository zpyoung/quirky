import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatInboxBatchEnvelope } from '../../shared/avatar/avatar-envelopes'
import type { InboxBatch, InboxItem, InboxItemKind } from '../../shared/avatar/avatar-types'
import { AvatarDatabase } from './avatar-database'
import { inboxItem } from './avatar-gate.test-fixture'
import { AVATAR_HELD_CALL_METHOD } from './avatar-held-call-reply'
import { AvatarInbox } from './avatar-inbox'
import { watchAvatarItemAnswers } from './avatar-item-answer-delivery'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { createAvatarStores, type AvatarStores } from './avatar-stores'

// the workstream's own question and source from the reported round
const WORKSTREAM_QUESTION =
  'The Feature pipeline would not start on this workstream: it failed validating the two attached worktrees, and no run was created. How should labels be built? Note on one-off runs: you approve each design step, and the service Implement gate runs pnpm test, which the service has no setup for (it uses uv run pytest), so it would likely stick there.'
const WORKSTREAM_SOURCE_ID =
  'plugin-approval:local:quirky.workstreams:project%3Agithub%3Azpyoung%2Fworkday-digest-service:dec_c1bd19a03f'
const RECOMMENDED_LABEL =
  'Recommended: no pipeline. One agent per repo, another reviews both PRs, merge service first, restart digest'

function item(
  overrides: Partial<InboxItem> & Pick<InboxItem, 'id' | 'kind' | 'source'>
): InboxItem {
  return {
    hostId: AVATAR_LOCAL_HOST_ID,
    remoteItemId: null,
    originalText: WORKSTREAM_QUESTION,
    floor: 'scope-change',
    blocked: true,
    informational: false,
    holdKey: overrides.source.id,
    directNotice: null,
    summary: null,
    deadlineAt: 0,
    state: 'resolved',
    batchId: null,
    settledBy: null,
    createdAt: 0,
    updatedAt: 0,
    resolution: { by: 'you', reason: 'answered', answerLabel: RECOMMENDED_LABEL, at: 0 },
    ...overrides
  }
}

describe('item answers delivered to the avatar', () => {
  let directory: string
  let database: AvatarDatabase
  let stores: AvatarStores
  let woken: InboxBatch[]
  let stop: () => void

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'avatar-item-answer-'))
    database = new AvatarDatabase(directory)
    stores = createAvatarStores(database)
    woken = []
    stop = watchAvatarItemAnswers({
      stores,
      canDeliver: () => true,
      serialized: (task) => task(),
      steerUserActions: async () => false,
      wake: (batch) => {
        woken.push(batch)
        return true
      },
      warn: () => {},
      now: () => 1_798_070_234_596
    })
  })
  afterEach(() => {
    stop()
    database.close()
    rmSync(directory, { recursive: true, force: true })
  })

  async function answer(itemId: string, optionId: string): Promise<InboxBatch> {
    stores.log.append({
      kind: 'user-acted',
      target: null,
      body: { method: 'needsYou.answer', itemId, answer: { optionId } }
    })
    await expect.poll(() => woken.length).toBe(1)
    const [batch] = woken
    if (!batch) {
      throw new Error('The answer never woke the avatar')
    }
    return batch
  }

  it('wakes the avatar with how a call that outlived its turn on a card ended', async () => {
    stores.log.append({
      kind: 'held',
      target: null,
      body: { verb: 'worktree.rm', host: AVATAR_LOCAL_HOST_ID, reasons: ['destructive'] }
    })
    stores.log.append({
      kind: 'held',
      target: null,
      body: {
        method: AVATAR_HELD_CALL_METHOD,
        verb: 'worktree.rm',
        host: AVATAR_LOCAL_HOST_ID,
        outcome: 'ran',
        result: '{"removed":true}'
      }
    })

    await expect.poll(() => woken.length).toBe(1)
    expect(woken[0]?.userActions.map((entry) => entry.body)).toEqual([
      expect.objectContaining({ method: AVATAR_HELD_CALL_METHOD, outcome: 'ran' })
    ])
  })

  it("tells the avatar a workstream's decision already reached the workstream", async () => {
    stores.inbox.save(
      item({
        id: 'itm_01MAJNC6V89W7VSYNSAJBR0GWQ',
        kind: 'workstream-decision',
        source: { kind: 'plugin-choice', id: WORKSTREAM_SOURCE_ID }
      })
    )

    const batch = await answer('itm_01MAJNC6V89W7VSYNSAJBR0GWQ', 'no-pipeline')

    expect(batch.userActions[0]?.body).toMatchObject({
      method: 'avatar.answer',
      answer: { optionId: 'no-pipeline' },
      source: { kind: 'plugin-choice', id: WORKSTREAM_SOURCE_ID },
      answerLabel: RECOMMENDED_LABEL,
      sourceHasAnswer: true
    })
    expect(formatInboxBatchEnvelope(batch)).toContain('"sourceHasAnswer":true')
  })

  it('leaves the follow-up to the avatar when the user answers a reopened item', async () => {
    stores.inbox.save(
      item({
        id: 'itm_reopened',
        kind: 'reopened',
        source: { kind: 'reopened', id: 'itm_settled' },
        answerOptions: [{ id: 'redo', label: 'Do it again' }]
      })
    )

    const batch = await answer('itm_reopened', 'redo')

    expect(batch.userActions[0]?.body).not.toHaveProperty('sourceHasAnswer')
  })
})

const COMMANDS = [
  'cat package.json; ls; ls ~/.claude/references/repos/ 2>/dev/null',
  'node -v; pnpm -v; cat vitest.config.ts; git config --get core.hooksPath',
  'HUSKY=0 pnpm install --frozen-lockfile',
  'pnpm test:run'
]
const WORKTREE =
  '063effe4-25f2-4b0c-b3a5-4eeebccb867a::/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-pando/slow-tests-check'
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function setup() {
  const db = new AvatarDatabase(':memory:')
  const stores = createAvatarStores(db)
  const wake = vi.fn<(batch: InboxBatch) => boolean>(() => true)
  const steerUserActions = vi.fn(async () => false)
  const inbox = new AvatarInbox({ stores, wake, setTimer: () => () => {} })
  let pending = Promise.resolve()
  const stop = watchAvatarItemAnswers({
    stores,
    canDeliver: () => true,
    serialized: (task) => {
      pending = pending.then(task)
      return pending
    },
    steerUserActions,
    wake,
    warn: vi.fn(),
    now: () => 1798095646872
  })
  cleanups.push(() => {
    stop()
    inbox.dispose()
    db.close()
  })
  return {
    stores,
    inbox,
    wake,
    steerUserActions,
    drain: () => pending,
    answer(kind: InboxItemKind, originalText: string, optionId = 'allow', hostId = 'local') {
      const item = stores.inbox.save(
        inboxItem({
          kind,
          holdKey: `answer:${originalText}`,
          state: 'resolved',
          originalText,
          hostId,
          source: { kind: 'terminal-approval', id: 'pando-agent', worktreeId: WORKTREE },
          resolution: {
            by: 'you',
            reason: 'answered',
            answerLabel: optionId === 'allow' ? 'Yes' : 'No',
            at: 1798095646872
          }
        })
      )
      return stores.log.append({
        kind: 'user-acted',
        target: null,
        body: { method: 'needsYou.answer', itemId: item.id, answer: { optionId } }
      })
    }
  }
}

describe('answers already delivered to an agent', () => {
  it.each([
    ['permission', 'allow'],
    ['permission', 'deny'],
    ['chat-prompt', 'allow'],
    ['chat-prompt', 'deny']
  ] as const)(
    'stays quiet about a %s %s and keeps it out of the next project wake',
    async (kind, optionId) => {
      const rig = setup()
      rig.steerUserActions.mockResolvedValue(true)
      for (const command of COMMANDS) {
        rig.answer(kind, command, optionId)
      }
      rig.answer(kind, COMMANDS[3], optionId, 'runtime:paired-mac')
      await rig.drain()
      expect(rig.steerUserActions).not.toHaveBeenCalled()
      expect(rig.wake).not.toHaveBeenCalled()

      rig.inbox.add(
        rig.stores.inbox.save(
          inboxItem({
            kind: 'finished',
            holdKey: 'runewright-report',
            originalText: "Runewright's tests fail on a missing fixture.",
            source: { kind: 'finished', id: 'runewright-report', repoId: 'runewright-repo' }
          })
        )
      )
      rig.inbox.flushNow()
      expect(rig.wake).toHaveBeenCalledOnce()
      const [batch] = rig.wake.mock.calls[0] ?? []
      if (!batch) {
        throw new Error('The Runewright report never woke the avatar')
      }
      expect(batch.userActions).toEqual([])
      const envelope = formatInboxBatchEnvelope(batch)
      for (const command of COMMANDS) {
        expect(envelope).not.toContain(command)
      }
    }
  )

  it.each(['approval', 'ask', 'reopened'] as const)(
    'still wakes for a %s answer the avatar may need to act on',
    async (kind) => {
      const rig = setup()
      rig.answer(
        kind,
        'The avatar wants to: Send to terminal term_8cad44ea-5c97-4f90-939b-decdfb0a078c'
      )
      await rig.drain()
      expect(rig.steerUserActions).toHaveBeenCalledOnce()
      expect(rig.wake).toHaveBeenCalledWith(
        expect.objectContaining({ items: [], userActions: [expect.any(Object)] })
      )
    }
  )
})

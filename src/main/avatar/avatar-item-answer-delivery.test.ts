import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InboxBatch, InboxItemKind } from '../../shared/avatar/avatar-types'
import { AvatarDatabase } from './avatar-database'
import { inboxItem } from './avatar-gate.test-fixture'
import { AVATAR_PENDING_USER_ACTIONS_MAX, AvatarInbox } from './avatar-inbox'
import { watchAvatarItemAnswers } from './avatar-item-answer-delivery'
import { createAvatarStores } from './avatar-stores'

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

function setup(canDeliver = true, enabled = true) {
  const db = new AvatarDatabase(':memory:')
  const stores = createAvatarStores(db)
  const wake = vi.fn<(batch: InboxBatch) => boolean>(() => true)
  const steerUserActions = vi.fn(async () => false)
  const inbox = new AvatarInbox({ stores, wake, setTimer: () => () => {} })
  let pending = Promise.resolve()
  const stop = watchAvatarItemAnswers({
    stores,
    canDeliver: () => canDeliver,
    enabled: () => enabled,
    serialized: (task) => {
      pending = pending.then(task)
      return pending
    },
    steerUserActions,
    queueUserAction: (entry) => inbox.addUserAction(entry),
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
  it.each([true, false])(
    'keeps all four Pando answers for a real wake, with delivery available: %s',
    async (canDeliver) => {
      const rig = setup(canDeliver)
      const entries = COMMANDS.map((command) => rig.answer('permission', command))
      await rig.drain()
      expect(rig.wake).not.toHaveBeenCalled()
      expect(rig.steerUserActions).not.toHaveBeenCalled()

      rig.inbox.flushNow()
      expect(rig.wake).not.toHaveBeenCalled()
      const news = rig.stores.inbox.save(
        inboxItem({ kind: 'finished', holdKey: 'pando-report', originalText: 'Pando notes' })
      )
      rig.wake.mockReturnValueOnce(false)
      rig.inbox.add(news)
      rig.inbox.flushNow()
      expect(rig.wake).toHaveBeenLastCalledWith(
        expect.objectContaining({
          items: [news],
          userActions: entries.map((entry, index) =>
            expect.objectContaining({
              id: entry.id,
              body: expect.objectContaining({
                method: 'avatar.answer',
                originalText: COMMANDS[index],
                answerLabel: 'Yes',
                state: 'resolved'
              })
            })
          )
        })
      )
      rig.inbox.add(news)
      rig.inbox.flushNow()
      expect(rig.wake).toHaveBeenCalledTimes(2)
      expect(rig.wake).toHaveBeenLastCalledWith(
        expect.objectContaining({
          items: [news],
          userActions: expect.arrayContaining(
            entries.map((entry) => expect.objectContaining({ id: entry.id }))
          )
        })
      )
      rig.inbox.add(
        rig.stores.inbox.save(inboxItem({ kind: 'finished', holdKey: 'runewright-report' }))
      )
      rig.inbox.flushNow()
      expect(rig.wake).toHaveBeenLastCalledWith(expect.objectContaining({ userActions: [] }))
    }
  )

  it.each(['permission', 'chat-prompt'] as const)(
    'does not steer a %s Yes or No into an unrelated running avatar turn',
    async (kind) => {
      const rig = setup()
      rig.steerUserActions.mockResolvedValue(true)
      rig.answer(kind, COMMANDS[0], 'allow')
      rig.answer(kind, COMMANDS[3], 'deny', 'runtime:paired-mac')
      await rig.drain()
      expect(rig.steerUserActions).not.toHaveBeenCalled()
      expect(rig.wake).not.toHaveBeenCalled()
      rig.inbox.add(rig.stores.inbox.save(inboxItem({ kind: 'finished', holdKey: 'next-report' })))
      rig.inbox.flushNow()
      expect(rig.wake).toHaveBeenCalledWith(
        expect.objectContaining({
          userActions: [
            expect.objectContaining({ body: expect.objectContaining({ answerLabel: 'Yes' }) }),
            expect.objectContaining({
              body: expect.objectContaining({ answerLabel: 'No', hostId: 'runtime:paired-mac' })
            })
          ]
        })
      )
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

  it('drops answers given while the avatar is turned off', async () => {
    const rig = setup(false, false)
    for (const command of COMMANDS) {
      rig.answer('permission', command)
    }
    await rig.drain()
    rig.inbox.add(rig.stores.inbox.save(inboxItem({ kind: 'finished', holdKey: 'pando-report' })))
    rig.inbox.flushNow()
    expect(rig.wake).toHaveBeenCalledWith(expect.objectContaining({ userActions: [] }))
  })

  it('keeps only the newest answers across a long quiet stretch', async () => {
    const rig = setup(false)
    const entries = Array.from({ length: AVATAR_PENDING_USER_ACTIONS_MAX + 5 }, (_, index) =>
      rig.answer('permission', `${COMMANDS[index % COMMANDS.length]} #${index}`)
    )
    await rig.drain()
    rig.inbox.add(rig.stores.inbox.save(inboxItem({ kind: 'finished', holdKey: 'pando-report' })))
    rig.inbox.flushNow()
    expect(rig.wake).toHaveBeenCalledWith(
      expect.objectContaining({
        userActions: entries
          .slice(-AVATAR_PENDING_USER_ACTIONS_MAX)
          .map((entry) => expect.objectContaining({ id: entry.id }))
      })
    )
  })
})

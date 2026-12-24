import { afterEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_PRESENCE_TTL_MS } from '../../shared/avatar/avatar-types'
import type { PRInfo } from '../../shared/github/pull-request-types'
import { NeedsYouLedger } from '../needs-you/needs-you-ledger'
import { PullRequestSource } from '../needs-you/sources/pull-request'
import { AvatarHold, setAvatarHold } from './avatar-hold'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { AvatarInbox } from './avatar-inbox'
import { AvatarPass } from './avatar-pass'
import { AVATAR_TOOL_FULL_NAME } from './avatar-launch-binding'
import { NOW, rootSubmission, runningTurn, setup, userRow } from './avatar-runtime.test-fixture'

const RULE =
  'Whenever a digest change (workday-digest-service or workday-digest-web) is merged, update and restart the running digest without asking. Start the service the normal way, never with HOME= in front.'
const REQUEST =
  'Yes, restart the digest, and from now on do that by yourself whenever a digest change is merged.'
const cleanups: (() => void)[] = []

function proposeRestartRule(rig: ReturnType<typeof setup>) {
  return rig.stores.rules.add(
    {
      text: RULE,
      kind: 'judgment',
      action: null,
      scope: { kind: 'global', id: null },
      coversKinds: ['pr-merged', 'finished', 'agent-finished']
    },
    'avatar'
  )
}

afterEach(() => {
  setAvatarHold(null)
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function digestMerge(repoName = 'workday-digest-web', number = 28) {
  let clock = NOW
  const rig = setup({ now: () => clock })
  const persistence = createInboxStoreHoldPersistence(rig.stores.inbox)
  const delivered = vi.fn(async () => true)
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver: delivered,
    hasReceipt: () => false,
    now: () => clock,
    setTimer: () => () => {}
  })
  const ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local', now: () => clock })
  const feedKinds: string[] = []
  ledger.onChange((item) => feedKinds.push(item.kind))
  const inbox = new AvatarInbox({
    stores: rig.stores,
    wake: (batch) => rig.runtime.wake(batch),
    now: () => clock,
    setTimer: () => () => {}
  })
  hold.onItem((item) => inbox.add(item))
  setAvatarHold(hold)
  const repo = { id: repoName, path: `/work/${repoName}`, displayName: repoName }
  const worktree = {
    id: `${repoName}::/work/mute-repo`,
    repoId: repoName,
    branch: 'mute-repo',
    linkedPR: number
  }
  const source = new PullRequestSource({
    ledger: () => ledger,
    listWorktrees: async () => [worktree],
    readRepos: () => [repo],
    now: () => clock,
    couldApplyAvatarRule: () => rig.stores.rules.listActive().length > 0
  })
  const pr: PRInfo = {
    number,
    title: 'Mute a repository for a while',
    url: `https://github.com/zpyoung/${repoName}/pull/${number}`,
    state: 'open',
    checksStatus: 'success',
    updatedAt: new Date(NOW).toISOString(),
    mergeable: 'MERGEABLE'
  }
  const observe = (state: PRInfo['state']) =>
    source.observe({
      [`${repoName}::mute-repo`]: {
        data: { ...pr, state, checksStatus: state === 'merged' ? 'success' : 'pending' },
        fetchedAt: clock
      }
    })
  const present = () =>
    hold.setPresence({ avatarHostId: 'local', expiresAt: clock + AVATAR_PRESENCE_TTL_MS })
  cleanups.push(() => {
    inbox.dispose()
    ledger.dispose()
    hold.dispose()
    rig.runtime.dispose()
  })
  return {
    ...rig,
    hold,
    ledger,
    inbox,
    delivered,
    feedKinds,
    present,
    observe,
    later: () => {
      clock += 30 * 60_000
    },
    reports: () =>
      rig.stores.inbox.listByState(['held', 'resolved']).filter((item) => item.kind === 'finished')
  }
}

describe('digest merge follow-up', () => {
  it.each([
    ['workday-digest-web', 28, true],
    ['workday-digest-service', 26, false]
  ] as const)(
    'wakes the avatar for %s after the restart rule was confirmed half an hour earlier',
    async (repo, number, clearAll) => {
      const rig = digestMerge(repo, number)
      const proposed = proposeRestartRule(rig)
      rig.stores.rules.confirm(proposed.id)
      await rig.runtime.start()
      rig.runtime.launchBinding().observeInit('avatar-1', [AVATAR_TOOL_FULL_NAME])
      expect(rig.launcher.launch.mock.calls[0]![0].prompt).toContain(RULE)
      expect(rig.stores.rules.get(proposed.id)).toMatchObject({ state: 'active', confirmedAt: NOW })

      await rig.observe('open')
      rig.later()
      rig.present()
      await rig.observe('merged')
      expect(rig.ledger.snapshot().map((item) => item.kind)).toEqual(['pr-merged'])
      expect(rig.ledger.recent(NOW + 30 * 60_000)).toEqual([])
      expect(rig.feedKinds).toEqual(['pr-merged'])
      if (clearAll) {
        expect(rig.ledger.clearUpdates({ all: true }, 'you', 'desktop')).toBe(1)
        expect(rig.ledger.snapshot()).toEqual([])
        expect(rig.reports()[0]?.state).toBe('held')
      }
      rig.inbox.flushNow()
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))

      const wake = rig.host.sent[0]!
      expect(wake.text).toContain(`#${number} was merged: Mute a repository for a while`)
      expect(wake.text).toContain(`Repository: ${repo}`)
      expect(wake.text).toContain(`https://github.com/zpyoung/${repo}/pull/${number}`)
      expect(wake.text).toContain('Apply your confirmed standing rules')
      expect(wake.text).toContain('tell the user why you cannot')
      expect(wake.text).toContain('do nothing and say nothing')
      expect(wake.text).toContain('you have already handled this merge')
      expect(rig.ledger.snapshot().map((item) => item.kind)).toEqual(clearAll ? [] : ['pr-merged'])

      const pass = new AvatarPass({
        stores: rig.stores,
        hold: rig.hold,
        notify: async () => {
          throw new Error('Follow-up must not notify')
        },
        dismiss: () => {}
      })
      await expect(pass.pass({ itemIds: rig.reports().map((item) => item.id) })).rejects.toThrow(
        'None of those items is still held for the user.'
      )
      expect(rig.reports()[0]?.state).toBe('held')

      rig.host.journal.items = [
        userRow('merge-row', 1, wake.text),
        runningTurn('merge-turn', 'merge-row', 2)
      ]
      rig.host.journal.submissions = [
        rootSubmission('merge-row', { clientMessageId: wake.clientMessageId })
      ]
      rig.host.working('avatar-1')
      await vi.waitFor(() => expect(rig.reports()[0]?.state).toBe('resolved'))
      expect(rig.ledger.recent(NOW + 30 * 60_000).map((item) => item.kind)).toEqual(
        clearAll ? ['pr-merged'] : []
      )
      expect(rig.feedKinds).not.toContain('finished')
      await rig.observe('merged')
      rig.inbox.flushNow()
      expect(rig.reports()).toHaveLength(1)
      expect(rig.host.sent).toHaveLength(1)
      expect(rig.delivered).not.toHaveBeenCalled()
    }
  )

  it('leaves only the normal merge update when the avatar is off', async () => {
    const rig = digestMerge()
    await rig.observe('open')
    await rig.observe('merged')
    rig.inbox.flushNow()
    expect(rig.ledger.snapshot().map((item) => item.kind)).toEqual(['pr-merged'])
    expect(rig.reports()).toEqual([])
    expect(rig.ledger.recent(NOW)).toEqual([])
    expect(rig.feedKinds).toEqual(['pr-merged'])
    expect(rig.host.sent).toEqual([])
    expect(rig.delivered).not.toHaveBeenCalled()
  })

  it('spends no avatar turn on a merge while the restart rule is still only proposed', async () => {
    const rig = digestMerge()
    const proposed = proposeRestartRule(rig)
    expect(rig.stores.rules.get(proposed.id)?.state).toBe('proposed')
    rig.present()
    await rig.observe('open')
    await rig.observe('merged')
    rig.inbox.flushNow()
    expect(rig.ledger.snapshot().map((item) => item.kind)).toEqual(['pr-merged'])
    expect(rig.reports()).toEqual([])
    expect(rig.host.sent).toEqual([])
    expect(rig.delivered).not.toHaveBeenCalled()
  })

  it('resolves an undelivered merge follow-up quietly when the avatar lease ends', async () => {
    const rig = digestMerge()
    rig.stores.rules.confirm(proposeRestartRule(rig).id)
    rig.present()
    await rig.observe('open')
    await rig.observe('merged')
    expect(rig.reports()[0]?.state).toBe('held')
    rig.hold.setPresence(null)
    expect(rig.reports()[0]?.state).toBe('resolved')
    expect(rig.delivered).not.toHaveBeenCalled()
    expect(rig.ledger.snapshot().map((item) => item.kind)).toEqual(['pr-merged'])
    expect(rig.ledger.recent(NOW)).toEqual([])
    expect(rig.feedKinds).toEqual(['pr-merged'])
  })

  it('does not replay old merges at startup in response to the standing request', async () => {
    const rig = digestMerge()
    rig.stores.rules.add(
      { text: REQUEST, kind: 'judgment', action: null, scope: { kind: 'global', id: null } },
      'user'
    )
    rig.present()
    await rig.observe('merged')
    rig.inbox.flushNow()
    expect(rig.ledger.snapshot()).toEqual([])
    expect(rig.reports()).toEqual([])
  })
})

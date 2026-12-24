import { describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { avatarSessionStateSchema } from '../../shared/avatar/avatar-schema'
import type { InboxBatch } from '../../shared/avatar/avatar-types'
import { splitWorktreeId } from '../../shared/worktree/id'
import { createGateHarness, inboxItem, WEB_WORKTREE } from './avatar-gate.test-fixture'
import { AvatarInbox } from './avatar-inbox'
import { recordedProjectWakes } from './avatar-project-wakes.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { inboxBatchTargetKeys } from './avatar-turn-reading'
import { NOW, rootSubmission, running, runningTurn, setup } from './avatar-runtime.test-fixture'

async function projectHost() {
  const rig = await running()
  rig.host.journal.items = [runningTurn('seed', 'seed-row', 1)]
  rig.host.working('avatar-1')
  await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('seed'))
  rig.host.journal.items = []
  rig.host.completeTurn('avatar-1', 'seed')
  await rig.runtime.start()
  const send = rig.host.raw.send.getMockImplementation()!
  rig.host.raw.send.mockImplementation(async (...args) => {
    const result = await send(...args)
    rig.host.journal.working = true
    return result
  })
  const inbox = new AvatarInbox({
    stores: rig.stores,
    wake: (batch) => rig.runtime.wake(batch),
    now: () => NOW,
    setTimer: () => () => {}
  })
  return { ...rig, inbox }
}

async function trackWake(rig: Awaited<ReturnType<typeof projectHost>>, index: number) {
  const sent = rig.host.sent[index]!
  const turnId = `wake-${index}`
  rig.host.journal.items = [
    runningTurn(turnId, agentJournalSubmissionKey(sent.clientMessageId), index + 3)
  ]
  rig.host.working('avatar-1')
  await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe(turnId))
  return turnId
}

function finish(rig: Awaited<ReturnType<typeof projectHost>>, turnId: string) {
  rig.host.journal.working = false
  rig.host.journal.items = []
  rig.host.completeTurn('avatar-1', turnId)
}

function payload(text: string): Pick<InboxBatch, 'items' | 'userActions'> {
  return JSON.parse(text.slice(text.indexOf('>') + 1, text.lastIndexOf('</inbox-batch>')))
}

describe('project-isolated avatar wakes', () => {
  it.each(recordedProjectWakes().map((items, index) => ({ items, round: index + 1 })))(
    'delivers every report from evidence batch $round as its own project turn without a user message',
    async ({ items }) => {
      const rig = await projectHost()
      const gate = createGateHarness()
      const worktrees = items.map((item) => ({
        id: item.source.worktreeId!,
        repoId: splitWorktreeId(item.source.worktreeId!)!.repoId
      }))
      gate.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.show', (params) => ({
        worktree: worktrees.find(
          (row) =>
            typeof params === 'object' &&
            params !== null &&
            'worktree' in params &&
            params.worktree === row.id
        )
      }))
      gate.stores.rules.add(
        {
          text: "Don't ask before starting agents: when the user asks for work, that is a yes.",
          kind: 'action',
          action: { verb: 'agent.launch', effect: 'allow' },
          scope: { kind: 'global', id: null }
        },
        'user'
      )
      for (const item of items) {
        rig.stores.inbox.save(item)
        rig.inbox.add(item)
      }
      rig.inbox.flushNow()
      for (const [index, item] of items.entries()) {
        await vi.waitFor(() => expect(rig.host.sent).toHaveLength(index + 1))
        const turnId = await trackWake(rig, index)
        expect(payload(rig.host.sent[index]!.text).items).toMatchObject([
          { source: item.source, originalText: item.originalText }
        ])
        gate.session.turn = rig.runtime.currentTurn()
        await gate.gate.invoke(gate.session.sessionId!, {
          verb: 'agent.launch',
          args: { worktree: item.source.worktreeId, agent: 'codex', prompt: item.originalText }
        })
        expect(gate.floor.holds).toEqual([])
        gate.floor.outcome = 'declined'
        await expect(
          gate.gate.invoke(gate.session.sessionId!, {
            verb: 'agent.launch',
            args: {
              worktree: items[(index + 1) % items.length]!.source.worktreeId,
              agent: 'codex',
              prompt: item.originalText
            }
          })
        ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
        gate.floor.holds.length = 0
        finish(rig, turnId)
      }
      await vi.waitFor(() => expect(rig.runtime.state().queuedInboxWakes).toEqual([]))
      rig.inbox.dispose()
      rig.runtime.dispose()
    }
  )

  it('retains the second project across a restart, without replaying the first or your action', async () => {
    const rig = await projectHost()
    const items = recordedProjectWakes()[1]!
    const action = rig.stores.log.append({
      kind: 'user-acted',
      target: null,
      body: { method: 'loops:stop' }
    })
    rig.inbox.addUserAction(action)
    for (const item of items) {
      rig.stores.inbox.save(item)
      rig.inbox.add(item)
    }
    rig.inbox.flushNow()
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
    expect(payload(rig.host.sent[0]!.text).userActions).toHaveLength(1)
    const turnId = await trackWake(rig, 0)
    const saved = avatarSessionStateSchema.parse(JSON.parse(JSON.stringify(rig.saved())))
    expect(saved.queuedInboxWakes).toHaveLength(1)
    rig.inbox.dispose()
    rig.runtime.dispose()

    const resumed = setup({ saved, stores: rig.stores, host: rig.host })
    const replay = new AvatarInbox({
      stores: rig.stores,
      wake: (batch) => resumed.runtime.wake(batch),
      setTimer: () => () => {}
    })
    replay.resume()
    replay.flushNow()
    await resumed.runtime.start()
    expect(rig.host.sent).toHaveLength(1)
    rig.host.journal.working = false
    rig.host.journal.items = []
    rig.host.completeTurn('avatar-1', turnId)
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(2))
    expect(payload(rig.host.sent[1]!.text)).toMatchObject({
      items: [{ source: items[1]!.source }],
      userActions: []
    })
    expect(resumed.runtime.state().queuedInboxWakes).toEqual([])
    replay.dispose()
    resumed.runtime.dispose()
  })

  it.each([false, true])(
    'does not repeat an accepted send across restart, including a failed first journal read (%s)',
    async (journalFails) => {
      const rig = await projectHost()
      const item = recordedProjectWakes()[1]![0]!
      rig.stores.inbox.save(item)
      rig.inbox.add(item)
      let interrupted = rig.runtime.state()
      const send = rig.host.raw.send.getMockImplementation()!
      rig.host.raw.send.mockImplementation(async (...args) => {
        interrupted = avatarSessionStateSchema.parse(JSON.parse(JSON.stringify(rig.saved())))
        return send(...args)
      })
      rig.inbox.flushNow()
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
      rig.runtime.dispose()
      rig.inbox.dispose()
      const sent = rig.host.sent[0]!
      rig.host.journal.working = false
      rig.host.journal.submissions = [
        rootSubmission('already-sent', { clientMessageId: sent.clientMessageId, origin: 'host' })
      ]
      const resumed = setup({ saved: interrupted, stores: rig.stores, host: rig.host })
      if (journalFails) {
        const history = rig.host.host.history
        vi.spyOn(rig.host.host, 'history')
          .mockImplementationOnce(history)
          .mockRejectedValueOnce(new Error('journal unavailable'))
      }
      await expect(resumed.runtime.start()).resolves.toMatchObject({ status: 'running' })
      if (journalFails) {
        expect(resumed.runtime.state().queuedInboxWakes).toHaveLength(1)
        rig.host.completeTurn('avatar-1', 'retry-boundary')
        await vi.waitFor(() => expect(resumed.runtime.state().queuedInboxWakes).toEqual([]))
      }
      expect(rig.host.sent).toHaveLength(1)
      expect(resumed.runtime.state().queuedInboxWakes).toEqual([])
      resumed.runtime.dispose()
    }
  )

  it('keeps the operation identity after an exception following durable acceptance', async () => {
    const rig = await projectHost()
    const item = recordedProjectWakes()[1]![0]!
    rig.stores.inbox.save(item)
    rig.inbox.add(item)
    const send = rig.host.raw.send.getMockImplementation()!
    rig.host.raw.send.mockImplementationOnce(async (...args) => {
      const result = await send(...args)
      rig.host.journal.submissions = [
        rootSubmission('accepted', {
          clientMessageId: result.value.clientMessageId,
          origin: 'host'
        })
      ]
      throw new Error('connection closed after admission')
    })
    rig.inbox.flushNow()
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
    await vi.waitFor(() => expect(rig.runtime.state().queuedInboxWakes?.[0]?.send).toBeDefined())
    expect(rig.runtime.state().queuedInboxWakes?.[0]?.send?.operationId).toBe(
      rig.host.sent[0]!.clientMessageId
    )
    finish(rig, 'interrupted')
    await vi.waitFor(() => expect(rig.runtime.state().queuedInboxWakes).toEqual([]))
    expect(rig.host.sent).toHaveLength(1)
    rig.runtime.dispose()
    rig.inbox.dispose()
  })

  it('drops an unadmitted interrupted report that resolved before restart', async () => {
    const rig = await projectHost()
    const item = recordedProjectWakes()[1]![0]!
    rig.stores.inbox.save(item)
    rig.inbox.add(item)
    let interrupted = rig.runtime.state()
    rig.host.raw.send.mockImplementationOnce(async () => {
      interrupted = avatarSessionStateSchema.parse(JSON.parse(JSON.stringify(rig.saved())))
      throw new Error('stopped before admission')
    })
    rig.inbox.flushNow()
    await vi.waitFor(() => expect(interrupted.queuedInboxWakes?.[0]?.send).toBeDefined())
    expect(rig.host.sent).toEqual([])
    rig.runtime.dispose()
    rig.inbox.dispose()
    rig.stores.inbox.transition([item.id], ['held'], (held) => ({ ...held, state: 'resolved' }))
    rig.host.journal.working = false
    const resumed = setup({ saved: interrupted, stores: rig.stores, host: rig.host })
    await resumed.runtime.start()
    expect(rig.host.sent).toEqual([])
    expect(resumed.runtime.state().queuedInboxWakes).toEqual([])
    resumed.runtime.dispose()
  })

  it('groups folder-project siblings, separates hosts and unplaced reports, and prioritizes a blocked project', async () => {
    const gate = createGateHarness()
    const wakes: InboxBatch[] = []
    const inbox = new AvatarInbox({
      stores: gate.stores,
      wake: (batch) => {
        wakes.push(batch)
        return true
      },
      setTimer: () => () => {}
    })
    const reports = recordedProjectWakes()[1]!
    // a finished report wakes at once, so the waiting items need a kind that still waits the window
    const first = inboxItem({ ...reports[0]!, kind: 'loop-needs-you' })
    const folder = (suffix: string) =>
      inboxItem({
        ...first,
        id: `folder-${suffix}`,
        source: { ...first.source, worktreeId: `folder-notes::/notes::workspace:${suffix}` }
      })
    const items = [
      folder('11111111-2222-4333-8444-555555555555'),
      folder('11111111-2222-4333-8444-666666666666'),
      inboxItem({ ...first, id: 'local' }),
      inboxItem({
        ...first,
        id: 'local-sibling',
        source: {
          ...first.source,
          worktreeId: `${splitWorktreeId(first.source.worktreeId!)!.repoId}::/another-checkout`
        }
      }),
      inboxItem({ ...first, id: 'remote', hostId: 'runtime:paired' }),
      inboxItem({ ...first, id: 'unknown-1', source: { kind: 'terminal', id: 'unknown-1' } }),
      inboxItem({ ...first, id: 'unknown-2', source: { kind: 'terminal', id: 'unknown-2' } }),
      inboxItem({ ...reports[1]!, blocked: true })
    ]
    for (const item of items) {
      gate.stores.inbox.save(item)
      inbox.add(item)
    }
    expect(wakes.map((wake) => wake.items.map((item) => item.id))).toEqual([
      [items[7]!.id],
      [items[0]!.id, items[1]!.id],
      ['local', 'local-sibling'],
      ['remote'],
      ['unknown-1'],
      ['unknown-2']
    ])
    const unknown = wakes[4]!
    gate.stores.rules.add(
      {
        text: "Don't ask before starting agents: when the user asks for work, that is a yes.",
        kind: 'action',
        action: { verb: 'agent.launch', effect: 'allow' },
        scope: { kind: 'global', id: null }
      },
      'user'
    )
    gate.session.turn = {
      turnId: 'unknown',
      origin: 'inbox',
      batchId: unknown.batchId,
      batchTargetKeys: inboxBatchTargetKeys(unknown.items),
      userText: null,
      screenContext: null
    }
    gate.floor.outcome = 'declined'
    await expect(
      gate.gate.invoke(gate.session.sessionId!, {
        verb: 'agent.launch',
        args: { worktree: WEB_WORKTREE, agent: 'codex', prompt: first.originalText }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    inbox.dispose()
  })
})

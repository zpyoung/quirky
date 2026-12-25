import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_RESOLVED_ITEM_RETENTION_MS } from '../../../shared/avatar/avatar-types'
import type { OwnerApprovalSubmitParams } from '../../../shared/plugins/owner-approvals'
import { AvatarDatabase } from '../../avatar/avatar-database'
import { AvatarHold, type AvatarHoldPersistence } from '../../avatar/avatar-hold'
import { AvatarHoldFeed } from '../../avatar/avatar-hold-feed'
import {
  AvatarHeldItemsFile,
  createInboxStoreHoldPersistence
} from '../../avatar/avatar-hold-persistence'
import { createAvatarStores } from '../../avatar/avatar-stores'
import {
  dispatchScopedOwnerApproval,
  PluginOwnerApprovalBroker
} from '../../plugins/plugin-owner-approvals'
import { NeedsYouLedger, setNeedsYouLedger } from '../needs-you-ledger'
import { bindNeedsYouPluginApprovals, pluginApprovalAttention } from './plugin-approval'

const PLUGIN = 'lab.probe'
const PROJECT = 'project:p1'
const SECRET = 'only-the-owner-said-this'
const ASK: OwnerApprovalSubmitParams = {
  operationId: 'op-1',
  projectKey: PROJECT,
  correlationId: 'corr-1',
  question: 'Ship the release?',
  options: [
    { id: 'ship', label: 'Ship it' },
    { id: 'wait', label: 'Wait' }
  ]
}

type Store = 'desktop' | 'headless'
const STORES: Store[] = ['desktop', 'headless']

let directory = ''
const stops: (() => void)[] = []

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quirky-owner-answer-'))
})

afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop()
  }
  setNeedsYouLedger(null)
  vi.useRealTimers()
  rmSync(directory, { recursive: true, force: true })
})

/** A host process over the files in `directory`; calling it again is a restart that ran no cleanup. */
function startHost(store: Store = 'desktop') {
  let persistence: AvatarHoldPersistence
  let inbox: ReturnType<typeof createAvatarStores>['inbox'] | null = null
  let database: AvatarDatabase | null = null
  if (store === 'desktop') {
    const opened = new AvatarDatabase(join(directory, 'avatar.db'))
    database = opened
    inbox = createAvatarStores(opened).inbox
    persistence = createInboxStoreHoldPersistence(inbox)
    stops.push(() => opened.close())
  } else {
    persistence = new AvatarHeldItemsFile(() => directory)
  }
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver: async () => true,
    hasReceipt: () => false,
    warn: () => {}
  })
  hold.start()
  stops.push(() => hold.dispose())
  const ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local' })
  setNeedsYouLedger(ledger)
  const alert = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the port reads only these runtime members.
  const runtime = {
    dispatchMobileNotification: alert,
    listProjects: () => [],
    listFolderWorkspaces: () => []
  } as unknown as Parameters<typeof pluginApprovalAttention>[0]
  const broker = new PluginOwnerApprovalBroker()
  bindNeedsYouPluginApprovals(runtime, broker)
  const port = pluginApprovalAttention(runtime, broker)

  const submit = (params: Partial<OwnerApprovalSubmitParams> = {}, pluginKey = PLUGIN) =>
    broker.submit(pluginKey, { ...ASK, ...params }, port)
  const cardOf = (correlationId = ASK.correlationId) => {
    const card = [...ledger.snapshot(), ...ledger.recent(Date.now())].find((item) =>
      item.holdKey.endsWith(correlationId)
    )
    if (!card) {
      throw new Error(`No card for ${correlationId}`)
    }
    return card
  }
  /** The steps of `needsYou.answer`, stopping after `until` as a host exit there would. */
  const answer = (
    until: 'claim' | 'broker' | 'ledger' = 'ledger',
    { correlationId = ASK.correlationId, pluginKey = PLUGIN, projectKey = PROJECT } = {}
  ) => {
    const card = cardOf(correlationId)
    const input = {
      pluginKey,
      projectKey,
      correlationId,
      optionId: 'ship',
      text: SECRET,
      actor: 'desktop'
    }
    const stored = broker.prepareAnswer(input)
    if (!stored) {
      throw new Error('not pending')
    }
    const answerLabel = card.answerOptions?.[0]?.label
    const claim = ledger.claim(
      card.id,
      { by: 'you', reason: 'answered', answerLabel, at: Date.now() },
      stored
    )
    expect(claim.status).toBe('claimed')
    if (until !== 'claim') {
      broker.resolve({ ...input, stored })
    }
    if (until === 'ledger') {
      ledger.resolve(card.holdKey)
    }
    return stored.deliveryId
  }
  const read = (cursor?: string, pluginKey = PLUGIN, projectKey = PROJECT) =>
    broker.changes(pluginKey, {
      projectKey,
      limit: 100,
      acknowledges: true,
      ...(cursor === undefined ? {} : { cursor })
    })
  return {
    broker,
    ledger,
    hold,
    inbox,
    database,
    persistence,
    port,
    alert,
    submit,
    cardOf,
    answer,
    read
  }
}

describe.each(STORES)('an accepted owner answer on the %s store', (store) => {
  it.each(['claim', 'broker', 'ledger'] as const)(
    'survives an exit after the %s step and is delivered until acknowledged',
    async (until) => {
      const first = startHost(store)
      await first.submit()
      const deliveryId = first.answer(until)

      const second = startHost(store)
      expect(await second.submit()).toMatchObject({ status: 'already_submitted' })
      expect(second.alert).not.toHaveBeenCalled()
      expect(second.cardOf()).toMatchObject({ state: 'resolved', answerDelivery: 'pending' })
      expect(second.read().items).toMatchObject([
        { deliveryId, optionId: 'ship', text: SECRET, actor: 'desktop' }
      ])
      // reading again, even past it, confirms nothing
      expect(second.read(second.read().cursor ?? undefined).items).toEqual([])
      expect(startHost(store).read().items).toMatchObject([{ deliveryId }])

      const third = startHost(store)
      expect(third.broker.acknowledge(PLUGIN, PROJECT, [deliveryId])).toBe(1)
      expect(third.broker.acknowledge(PLUGIN, PROJECT, [deliveryId])).toBe(0)
      expect(third.cardOf().answerDelivery).toBe('acknowledged')
      expect(third.ledger.pendingOwnerAnswers()).toEqual([])
      expect(startHost(store).read().items).toEqual([])
    }
  )

  it('accepts nothing when the host exits before the claim', async () => {
    const first = startHost(store)
    await first.submit()

    const second = startHost(store)
    expect(second.cardOf().state).toBe('direct')
    expect(second.cardOf().resolution ?? null).toBeNull()
    await second.submit()
    expect(second.read().items).toEqual([])
    second.answer()
    expect(second.read().items).toHaveLength(1)
  })

  it('keeps an unacknowledged answer past retention and no content after it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T10:00:00Z') })
    const first = startHost(store)
    await first.submit()
    const deliveryId = first.answer()
    vi.setSystemTime(Date.now() + AVATAR_RESOLVED_ITEM_RETENTION_MS + 1)

    const second = startHost(store)
    second.inbox?.prune()
    await second.submit({ operationId: 'op-2', correlationId: 'corr-2' })
    expect(second.read().items).toMatchObject([{ deliveryId, text: SECRET }])
    second.broker.acknowledge(PLUGIN, PROJECT, [deliveryId])
    expect(JSON.stringify(second.ledger.pendingOwnerAnswers())).not.toContain(SECRET)
    if (store === 'headless') {
      expect(readFileSync(join(directory, 'fork-avatar', 'held-items.json'), 'utf8')).not.toContain(
        SECRET
      )
    } else {
      second.inbox?.prune()
      expect(() => second.cardOf()).toThrow('No card')
    }
  })

  it('still holds an unacknowledged answer on disk after a retention prune', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T10:00:00Z') })
    const first = startHost(store)
    await first.submit()
    const deliveryId = first.answer()
    vi.setSystemTime(Date.now() + AVATAR_RESOLVED_ITEM_RETENTION_MS + 1)

    const second = startHost(store)
    second.inbox?.prune()
    await second.submit({ operationId: 'op-2', correlationId: 'corr-2' })

    expect(startHost(store).read().items).toMatchObject([{ deliveryId, text: SECRET }])
  })

  it.each(['acknowledged', 'read'] as const)(
    'closes a card left open by a failed write once its answer is %s',
    async (how) => {
      const first = startHost(store)
      await first.submit()
      const card = first.cardOf()
      const input = { pluginKey: PLUGIN, projectKey: PROJECT, correlationId: ASK.correlationId }
      const stored = first.broker.prepareAnswer({ ...input, optionId: 'ship', actor: 'desktop' })
      first.ledger.claim(
        card.id,
        { by: 'you', reason: 'answered', at: Date.now() },
        stored ?? undefined
      )
      const failing = vi.spyOn(first.persistence, 'transition').mockImplementation(() => {
        throw new Error('ENOSPC')
      })
      first.broker.resolve({ ...input, actor: 'desktop', stored: stored ?? undefined })
      first.ledger.resolve(card.holdKey)
      failing.mockRestore()
      if (how === 'acknowledged') {
        first.broker.acknowledge(PLUGIN, PROJECT, [stored?.deliveryId ?? ''])
      } else {
        const page = first.broker.changes(PLUGIN, { projectKey: PROJECT })
        first.broker.changes(PLUGIN, { projectKey: PROJECT, cursor: page.cursor ?? '' })
      }
      expect(first.ledger.snapshot()).toHaveLength(1)

      expect(startHost(store).ledger.snapshot()).toEqual([])
    }
  )

  it('never puts the accepted answer on an item that anything reads', async () => {
    const host = startHost(store)
    await host.submit()
    const feed = new AvatarHoldFeed(host.hold)
    const frames: unknown[] = []
    feed.subscribe(undefined, (frame) => frames.push(frame))
    const changes: unknown[] = []
    host.ledger.onChange((item) => changes.push(item))
    host.answer()
    const card = host.cardOf()
    feed.subscribe(undefined, (frame) => frames.push(frame))

    const exposed = JSON.stringify([
      card,
      host.ledger.get(card.id),
      host.ledger.snapshot(),
      host.ledger.recent(Date.now()),
      host.hold.items(['resolved', 'direct']),
      changes,
      frames
    ])
    expect(exposed).not.toContain(SECRET)
    expect(exposed).not.toContain('ownerAnswer')
    feed.dispose()
  })
})

describe('owner answer delivery', () => {
  it('starts over a read-only avatar.db and still delivers what it holds', async () => {
    const first = startHost()
    await first.submit()
    await first.submit({ operationId: 'op-2', correlationId: 'corr-2' })
    await first.submit({ operationId: 'op-3', correlationId: 'corr-3' })
    // one answer to finish, one to discard as superseded and one claim to release
    const deliveryId = first.answer('claim')
    first.answer('ledger', { correlationId: 'corr-2' })
    first.port.onSubmit?.(PLUGIN, 'newer', { ...ASK, correlationId: 'corr-2' })
    first.ledger.claim(first.cardOf('corr-3').id, {
      by: 'you',
      reason: 'answered',
      at: Date.now()
    })
    first.database?.connection().exec('PRAGMA user_version = 99')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const second = startHost()

    expect(second.database?.isReadOnly()).toBe(true)
    expect(second.read().items).toContainEqual(expect.objectContaining({ deliveryId }))
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('writes nothing when a headless host starts with nothing to restore', () => {
    startHost('headless')

    expect(existsSync(join(directory, 'fork-avatar', 'held-items.json'))).toBe(false)
  })

  it('keeps every unacknowledged answer past 500 and refuses new questions meanwhile', async () => {
    const first = startHost()
    const ids = Array.from({ length: 502 }, (_, index) => `many-${index}`)
    for (const id of ids) {
      await first.submit({ operationId: id, correlationId: id })
    }
    const delivered = ids.map((correlationId) => first.answer('ledger', { correlationId }))

    const second = startHost()
    await expect(second.submit()).rejects.toThrow('owner_approvals_backlog')
    await second.submit({ operationId: 'note', correlationId: 'note', informational: true })
    const seen: string[] = []
    let cursor: string | undefined
    for (let page = second.read(); page.items.length > 0; page = second.read(cursor)) {
      seen.push(...page.items.map((item) => item.deliveryId ?? ''))
      second.broker.acknowledge(PLUGIN, PROJECT, seen.slice(-page.items.length))
      cursor = page.cursor ?? undefined
    }
    expect(new Set(seen)).toEqual(new Set(delivered))
    expect(await second.submit()).toMatchObject({ status: 'pending' })
  }, 60_000)

  it('publishes each answer a plugin acknowledges, without its text, past a failing listener', async () => {
    const host = startHost()
    await host.submit()
    await host.submit({ operationId: 'op-2', correlationId: 'corr-2' })
    const delivered = [host.answer(), host.answer('ledger', { correlationId: 'corr-2' })]
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    host.ledger.onChange(() => {
      throw new Error('listener down')
    })
    const heard: unknown[] = []
    host.ledger.onChange((item) => heard.push(item))

    expect(host.broker.acknowledge(PLUGIN, PROJECT, delivered)).toBe(2)

    expect(heard).toMatchObject([
      { id: host.cardOf().id, state: 'resolved', answerDelivery: 'acknowledged' },
      { id: host.cardOf('corr-2').id, state: 'resolved', answerDelivery: 'acknowledged' }
    ])
    expect(JSON.stringify(heard)).not.toContain(SECRET)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(host.ledger.pendingOwnerAnswers()).toEqual([])
    warn.mockRestore()
  })

  it('restarts a stale or unreadable cursor from the oldest answer and says so', async () => {
    const first = startHost()
    await first.submit()
    first.answer()
    const before = first.read().cursor ?? ''

    const second = startHost()
    expect(second.read(before)).toMatchObject({ reset: true, items: [{ text: SECRET }] })
    expect(second.read('nonsense')).toMatchObject({ reset: true, items: [{ text: SECRET }] })
    expect(second.read()).not.toHaveProperty('reset')
  })

  it('refuses an answer after a withdrawal and still delivers one accepted before it', async () => {
    const first = startHost()
    await first.submit()
    await first.submit({ operationId: 'op-2', correlationId: 'corr-2' })
    first.answer()
    const withdraw = (correlationId: string) =>
      first.broker.withdraw(PLUGIN, { projectKey: PROJECT, correlationId }, first.port)

    expect(await withdraw('corr-2')).toEqual({ withdrawn: true })
    expect(() => first.answer('ledger', { correlationId: 'corr-2' })).toThrow('not pending')
    expect(await withdraw('corr-1')).toEqual({ withdrawn: false })
    expect(startHost().read().items).toMatchObject([{ correlationId: 'corr-1' }])
  })

  it.each([
    ['options', { options: [{ id: 'ship', label: 'Delete it' }] }],
    ['floor', { floor: 'irreversible' as const }]
  ])('discards an answer and asks again when the %s changed', async (_what, change) => {
    const first = startHost()
    await first.submit()
    first.answer()
    const answered = first.cardOf().id

    const second = startHost()
    expect(await second.submit(change)).toMatchObject({ status: 'pending' })
    expect(second.read().items).toEqual([])
    expect(second.ledger.pendingOwnerAnswers()).toEqual([])
    expect(second.ledger.snapshot()).toMatchObject([{ state: 'direct' }])
    expect(second.ledger.snapshot()[0]?.id).not.toBe(answered)
  })

  it('delivers an answer when only the wording changed', async () => {
    const first = startHost()
    await first.submit()
    first.answer()

    const second = startHost()
    expect(await second.submit({ question: 'Ship the release today?' })).toMatchObject({
      status: 'already_submitted'
    })
    expect(second.read().items).toHaveLength(1)
  })

  it('gives a changed open question a new card, so an old one cannot answer it', async () => {
    const host = startHost()
    await host.submit()
    const shown = host.cardOf().id

    await startHost().submit({ options: [{ id: 'ship', label: 'Delete it' }] })

    const after = startHost()
    expect(after.ledger.get(shown)).toMatchObject({ state: 'resolved' })
    expect(after.ledger.snapshot()[0]?.id).not.toBe(shown)
  })

  it('restores an unread answer for a v1 plugin, and not one it read past', async () => {
    const first = startHost()
    await first.submit()
    await first.submit({ operationId: 'op-2', correlationId: 'corr-2' })
    first.answer()

    const second = startHost()
    const page = second.broker.changes(PLUGIN, { projectKey: PROJECT })
    expect(Object.keys(page)).toEqual(['items', 'cursor'])
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).not.toHaveProperty('deliveryId')
    second.broker.changes(PLUGIN, { projectKey: PROJECT, cursor: page.cursor ?? '' })
    expect(second.cardOf().answerDelivery).toBe('unconfirmed')
    expect(startHost().read().items).toEqual([])
  })

  it('reads and acknowledges only the calling plugin and project', async () => {
    const host = startHost()
    await host.submit()
    await host.submit({ correlationId: 'folder', projectKey: 'folder:f1' })
    await host.submit({ correlationId: 'other' }, 'lab.other')
    const own = host.answer()
    const folder = host.answer('ledger', { correlationId: 'folder', projectKey: 'folder:f1' })
    const other = host.answer('ledger', { correlationId: 'other', pluginKey: 'lab.other' })
    const call = (method: 'ownerApprovals.acknowledge', projectKey: string) =>
      dispatchScopedOwnerApproval(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the grant check reads only these members.
        {
          pluginKey: PLUGIN,
          projectScopes: [PROJECT],
          manifest: {
            requires: { ownerApprovals: 1, projects: 1 },
            capabilities: [{ kind: 'ownerApprovals:request' }, { kind: 'projects:read' }]
          }
        } as unknown as Parameters<typeof dispatchScopedOwnerApproval>[0],
        method,
        { projectKey, deliveryIds: [own, folder, other] },
        host.broker,
        host.port,
        () => {}
      )

    expect(await call('ownerApprovals.acknowledge', PROJECT)).toEqual({ acknowledged: 1 })
    await expect(call('ownerApprovals.acknowledge', 'folder:f1')).rejects.toThrow('scope_denied')
    expect(host.read(undefined, PLUGIN, 'folder:f1').items).toMatchObject([{ deliveryId: folder }])
    expect(host.read(undefined, 'lab.other').items).toMatchObject([{ deliveryId: other }])
  })

  it('reopens a card an older release claimed without keeping the answer', async () => {
    const first = startHost()
    await first.submit()
    first.ledger.claim(first.cardOf().id, { by: 'you', reason: 'answered', at: Date.now() })

    const second = startHost()
    expect(second.cardOf()).toMatchObject({ state: 'direct', resolution: null })
    await second.submit()
    expect(second.read().items).toEqual([])
    second.answer()
    expect(second.read().items).toHaveLength(1)
  })

  it('accepts nothing when the answer cannot be written to disk', async () => {
    const host = startHost('headless')
    await host.submit()
    const file = join(directory, 'fork-avatar', 'held-items.json')
    rmSync(file)
    mkdirSync(file)

    expect(() => host.answer()).toThrow()
    expect(host.cardOf().resolution).toBeUndefined()
    expect(host.ledger.pendingOwnerAnswers()).toEqual([])
    expect(host.read().items).toEqual([])

    rmdirSync(file)
    host.answer()
    expect(host.read().items).toHaveLength(1)
  })
})

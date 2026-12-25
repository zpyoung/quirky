import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOT_ITEM_REWAKE_CAP, BOT_ITEM_TURN_CAP } from '../../shared/bots/bot-limits'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { BotAssignments } from './bot-assignment-outcomes'
import { BotDatabase } from './bot-database'
import { BotRuntime, type BotAvatarPort } from './bot-runtime'
import { BotScheduler } from './bot-scheduler'
import { BotStore } from './bot-store'

const definition: BotDefinition = {
  id: 'bot-0',
  name: 'Shepherd',
  instructions: 'Track release chores.',
  channels: ['home'],
  schedule: null,
  template: null,
  model: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null
}

let now: number
let home: string
let database: BotDatabase
let store: BotStore
let runtime: BotRuntime
let scheduler: BotScheduler
let launches: string[]
let sends: string[]
let raises: Parameters<BotAvatarPort['raise']>[0][]

beforeEach(async () => {
  now = Date.parse('2026-03-07T10:00:00-05:00')
  home = await mkdtemp(join(tmpdir(), 'quirky-bot-scheduler-'))
  database = new BotDatabase(':memory:')
  store = new BotStore(database, () => now)
  launches = []
  sends = []
  raises = []
  let minted = 0
  runtime = new BotRuntime({
    store,
    now: () => now,
    launcher: {
      ensureHome: async () => ({
        folderWorkspaceId: 'bot-home',
        workspaceKey: 'folder:bot-home',
        folderPath: home
      }),
      mintSessionId: () => `session-${++minted}`,
      launch: async ({ title }) => {
        launches.push(title)
        return { tabId: null }
      },
      send: async (_sessionId, text) => {
        sends.push(text)
        return true
      },
      close: async () => {},
      retireIdle: async (_id, retire) => {
        retire()
      },
      lastReply: async () => null
    },
    avatar: {
      logUpdate: () => {},
      raise: async (ask) => {
        raises.push(ask)
      },
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('Unexpected tool profile request')
    },
    toolFreeProfile: () => {
      throw new Error('Unexpected tool-free profile request')
    },
    isBotHomeLocation: () => false
  })
  scheduler = new BotScheduler({ runtime, now: () => now })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  database.close()
  await rm(home, { recursive: true, force: true })
})

function addBot(bot = definition): void {
  store.saveBot(bot)
  store.setSetting(`tidy:${bot.id}`, {
    lastSlot: Date.parse('2027-01-01Z'),
    lastResult: 'unchanged'
  })
}

function openItem() {
  addBot()
  return store.openItem({
    botId: definition.id,
    title: 'Check release',
    askedBy: 'owner',
    status: 'working',
    chatId: null
  })
}

describe('bot scheduling', () => {
  it('catches up one local-time run per bot after sleep across DST, five per tick', async () => {
    vi.stubEnv('TZ', 'America/New_York')
    const ids = Array.from({ length: 6 }, (_, i) => `bot-${i}`)
    for (const id of ids) {
      addBot({
        ...definition,
        id,
        name: id,
        schedule: {
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          timezone: 'America/New_York',
          summary: 'Morning check',
          confirmedAt: now,
          nextRunAt: null
        }
      })
    }
    await scheduler.tick()
    const runs = () => ids.map((id) => store.getBot(id)?.schedule?.nextRunAt)
    const missed = Date.parse('2026-03-08T09:00:00-04:00')
    expect(runs()).toEqual(ids.map(() => missed))
    expect(launches).toEqual([])

    now = Date.parse('2026-03-10T10:00:00-04:00')
    const next = Date.parse('2026-03-11T09:00:00-04:00')
    await Promise.all([scheduler.tick(), scheduler.tick()])
    // one round's attempts run side by side, so their launch order is not fixed
    expect(launches.toSorted()).toEqual(ids.slice(0, 5).map((id) => `${id} · Morning check`))
    // every missed run was taken in durably, so each schedule moved on; the sixth waits its turn
    expect(runs()).toEqual(ids.map(() => next))
    expect(runtime.queuedCount('bot-5')).toBe(1)

    await scheduler.tick()
    await new BotScheduler({ runtime, now: () => now }).tick()
    expect(launches.toSorted()).toEqual(ids.map((id) => `${id} · Morning check`))
    expect(runs()).toEqual(ids.map(() => next))
  })

  it('moves a next run saved on the host’s clock onto the schedule’s zone', async () => {
    vi.stubEnv('TZ', 'UTC')
    addBot({
      ...definition,
      schedule: {
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        timezone: 'America/New_York',
        summary: 'Morning check',
        confirmedAt: now,
        nextRunAt: Date.parse('2026-03-08T09:00:00Z')
      }
    })
    const nextRunAt = () => store.getBot(definition.id)?.schedule?.nextRunAt
    now = Date.parse('2026-03-08T09:00:30Z')
    await scheduler.tick()
    expect(launches).toEqual([])
    expect(nextRunAt()).toBe(Date.parse('2026-03-08T09:00:00-04:00'))

    now = Date.parse('2026-03-08T09:00:30-04:00')
    await scheduler.tick()
    expect(launches).toEqual(['Shepherd · Morning check'])
    expect(nextRunAt()).toBe(Date.parse('2026-03-09T09:00:00-04:00'))
  })

  it('does not deliver a one-shot wait again on a later scheduler instance', async () => {
    addBot()
    const dueAt = now + 60_000
    store.saveWait({
      id: 'one-shot',
      botId: definition.id,
      itemId: null,
      chatId: null,
      kind: 'reminder',
      note: 'Check release',
      dueAt,
      expiryOnly: false,
      state: 'pending',
      createdAt: now,
      firedAt: null
    })
    await scheduler.tick()
    expect(launches).toEqual([])
    now += 8 * 60 * 60_000
    await scheduler.tick()
    await new BotScheduler({ runtime, now: () => now }).tick()
    expect(launches).toEqual(['Shepherd · Check release'])
    expect(store.getWait('one-shot')).toMatchObject({ state: 'fired', firedAt: now })
  })
})

describe('assignments whose item closes from the item side', () => {
  /** A lead's root assignment, a fixer's child of it, and the worker the fixer launched for that. */
  async function delegatedWork() {
    for (const id of ['lead', 'fixer']) {
      addBot({ ...definition, id, name: id })
    }
    const assignments = new BotAssignments({
      database,
      bots: store,
      deliveries: runtime.deliveries,
      now: () => now,
      closeItem: (itemId, outcome, note) => runtime.closeItem(itemId, outcome, note),
      workers: {
        claim: async () => ({ claim: 'claim-1', ptyId: null }),
        probe: async () => ({ state: 'live', ptyId: null }),
        stop: async () => ({ state: 'stopped' })
      }
    })
    const root = assignments.openRow({
      assignmentId: 'basg_root',
      botId: 'lead',
      title: 'Fix the login loop',
      workstreamId: null,
      parentAssignmentId: null,
      acceptance: []
    })
    const carried = assignments.delegate({ kind: 'bot', botId: 'lead' }, root.assignmentId, {
      assignmentId: 'basg_carried',
      botId: 'fixer',
      title: 'Find the cause',
      acceptance: []
    })
    const patch = assignments.delegate({ kind: 'bot', botId: 'fixer' }, carried.assignmentId, {
      assignmentId: 'basg_patch',
      botId: 'fixer',
      title: 'Patch it',
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' },
      acceptance: []
    })
    assignments.linkWorker(
      {
        botId: 'fixer',
        chatId: 'chat-fixer',
        itemId: patch.itemId,
        hostId: 'local',
        worktreeId: 'wt-fix',
        agent: 'claude',
        origin: 'owner',
        createdAt: now,
        paneKey: 'pane-fix',
        sessionId: 'session-fix'
      },
      { launchHandle: null, launcherSessionId: 'session-lead', launchProof: null }
    )
    const passes = new BotScheduler({ runtime, assignments, now: () => now })
    await passes.tick()
    const workerState = () => assignments.rows.workers(patch.assignmentId)[0]?.state
    expect(workerState()).toBe('live')
    return { assignments, root, carried, patch, workerState, passes }
  }

  it.each([
    {
      closed: 'its capped item is canceled',
      close: (itemId: string) => runtime.cancelItem(itemId, 'Canceled at its cap'),
      reason: 'Canceled at its cap',
      worker: 'stopped'
    },
    {
      closed: 'its bot is deleted, which leaves workers running',
      close: () => runtime.delete('fixer'),
      reason: 'Canceled when the bot was deleted',
      worker: 'live'
    }
  ])('cancels the assignment and wakes its parent when $closed', async (scenario) => {
    const { assignments, root, carried, patch, workerState, passes } = await delegatedWork()
    expect(assignments.view(root).blockers).toContain('children-open')

    await scenario.close(carried.itemId)
    await passes.tick()

    for (const { assignmentId } of [carried, patch]) {
      expect(assignments.require(assignmentId)).toMatchObject({
        state: 'canceled',
        cancelReason: scenario.reason
      })
    }
    expect(workerState()).toBe(scenario.worker)
    expect(
      runtime.deliveries.byOccurrence('lead', 'assignment:basg_carried:canceled')?.trigger?.text
    ).toContain(scenario.reason)
    expect(assignments.view(root).blockers).not.toContain('children-open')
  })

  it('leaves the assignment open when its item closed as done, so its bot can still report', async () => {
    const { assignments, carried, workerState, passes } = await delegatedWork()

    await runtime.closeItem(carried.itemId, 'done', 'Found it')
    await passes.tick()

    expect(assignments.require(carried.assignmentId).state).toBe('open')
    expect(workerState()).toBe('live')
  })
})

describe('bot item limits', () => {
  it('escalates at the turn limit and does not raise again for another completion', async () => {
    const item = openItem()
    const chat = await runtime.deliver({
      botId: definition.id,
      kind: 'avatar',
      title: item.title,
      askedBy: 'avatar',
      itemId: item.id,
      text: 'Track the release'
    })
    if (!chat?.sessionId) {
      throw new Error('Expected a running bot chat')
    }
    for (let turn = 0; turn < BOT_ITEM_TURN_CAP + 1; turn++) {
      runtime.onTurnCompleted(chat.sessionId)
    }
    await runtime.flushSome(definition.id, 1)
    expect(raises).toEqual([
      expect.objectContaining({ reason: 'cap', item: expect.objectContaining({ id: item.id }) })
    ])
    expect(store.getItem(item.id)).toMatchObject({
      turns: BOT_ITEM_TURN_CAP,
      status: 'needs-you',
      cappedAt: now
    })
  })

  it('stops timer delivery after the re-wake limit and escalates once', async () => {
    const item = openItem()
    const trigger = {
      botId: definition.id,
      kind: 'timer',
      title: item.title,
      askedBy: 'timer',
      itemId: item.id,
      rewake: true,
      text: 'Check the release'
    } as const
    const chat = await runtime.deliver(trigger)
    if (!chat) {
      throw new Error('Expected a running bot chat')
    }
    for (let wake = 1; wake < BOT_ITEM_REWAKE_CAP; wake++) {
      await runtime.deliver({ ...trigger, chatId: chat.id })
    }
    await expect(runtime.deliver({ ...trigger, chatId: chat.id })).resolves.toBeNull()
    await expect(runtime.deliver({ ...trigger, chatId: chat.id })).resolves.toBeNull()
    expect(sends).toEqual(Array.from({ length: BOT_ITEM_REWAKE_CAP - 1 }, () => trigger.text))
    expect(raises).toEqual([
      expect.objectContaining({ reason: 'cap', item: expect.objectContaining({ id: item.id }) })
    ])
    expect(store.getItem(item.id)).toMatchObject({ status: 'needs-you', cappedAt: now })
  })

  it('does not reopen a closed item when a late wake finds it at the re-wake limit', async () => {
    const item = openItem()
    const trigger = {
      botId: definition.id,
      kind: 'timer',
      title: item.title,
      askedBy: 'timer',
      itemId: item.id,
      rewake: true,
      text: 'Check the release'
    } as const
    for (let wake = 0; wake < BOT_ITEM_REWAKE_CAP; wake++) {
      await runtime.deliver(trigger)
    }
    await runtime.closeItem(item.id, 'done', 'Released')
    await runtime.deliver(trigger)
    expect(store.getItem(item.id)).toMatchObject({ status: 'done', cappedAt: null })
    expect(raises).toEqual([])
  })
})

describe('undoing a tidy-up', () => {
  it('files the moved lines again when the Undo is undone, and takes them out on the next Undo', async () => {
    addBot()
    const facts = Array.from({ length: 10 }, (_, i) => `- 2026-02-${i + 10} fact ${i}`)
    const [archived, filed, ...kept] = facts
    const original = `# Memory\n\n${facts.join('\n')}\n`
    const tidied = `# Memory\n\n${kept.join('\n')}\n`
    await mkdir(join(home, 'memory'))
    await writeFile(join(home, 'MEMORY.md'), original)
    vi.spyOn(runtime, 'runToolFree').mockResolvedValue(
      `BEGIN MEMORY.md\n${tidied}END MEMORY.md\nBEGIN memory/release.md\n${filed}\nEND memory/release.md`
    )
    const files = () =>
      Promise.all(
        ['MEMORY.md', 'memory/release.md', 'memory/archive.md'].map((name) =>
          readFile(join(home, name), 'utf8')
        )
      )
    const undoLatest = async () => {
      const latest = store.listMemoryHistory(definition.id).find((row) => !row.undone)
      return runtime.undoMemory(definition.id, latest?.id ?? '')
    }
    const filedAway = [tidied, expect.stringContaining(filed), expect.stringContaining(archived)]
    const takenBack = [
      original,
      expect.not.stringContaining(filed),
      expect.not.stringContaining(archived)
    ]

    await expect(scheduler.tidyUp(definition, now)).resolves.toBe('applied')
    expect(await files()).toEqual(filedAway)
    for (const expected of [takenBack, filedAway, takenBack, filedAway]) {
      expect(await undoLatest()).toBe(true)
      expect(await files()).toEqual(expected)
    }
  })
})

describe('bot tidy-up on Mercury', () => {
  it('starts no chat for a tidy-up the bot can not run, and records why', async () => {
    addBot()
    vi.spyOn(runtime, 'toolFreeBlocked').mockReturnValue('mercury-unmetered')

    await expect(scheduler.tidyUp(definition, now)).resolves.toBe('mercury-unmetered')

    expect(launches).toEqual([])
    expect(scheduler.tidyState(definition.id)).toMatchObject({ lastResult: 'mercury-unmetered' })
  })
})

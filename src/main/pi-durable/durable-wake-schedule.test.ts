import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PiDurableSchedule } from './durable-worker-protocol'
import { PiDurableWakeSchedule, type PiDurableWakeChat } from './durable-wake-schedule'

const NOW: PiDurableSchedule = { state: 'active' }

let home: string
let chats: PiDurableWakeChat[]
let listChats: () => PiDurableWakeChat[]
let mayGoOnUnattended: (sessionId: string) => boolean
let running: Set<string>
let answered: Set<string>
let started: string[]
let said: string[]
let whenStarted: (sessionId: string, isExplained: () => boolean) => void
let wakes: PiDurableWakeSchedule | undefined
let givenUp: PromiseWithResolvers<void>

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'pi-durable-wakes-'))
  chats = []
  listChats = () => chats
  mayGoOnUnattended = () => true
  running = new Set()
  answered = new Set()
  started = []
  said = []
  whenStarted = (sessionId) => running.add(sessionId)
  givenUp = Promise.withResolvers<void>()
})

afterEach(() => {
  wakes?.dispose()
  vi.useRealTimers()
  rmSync(home, { recursive: true, force: true })
})

/** A chat with what its last worker saved in its folder. */
function chat(sessionId: string, schedule: PiDurableSchedule, host?: { pid: number }) {
  const directory = join(home, sessionId)
  mkdirSync(directory)
  writeFileSync(join(directory, 'schedule.json'), JSON.stringify(schedule))
  if (host) {
    const worker = { pid: 1, startedAt: 0, host: { ...host, startedBy: Date.now() } }
    writeFileSync(join(directory, 'worker-process.json'), JSON.stringify(worker))
  }
  const added = { sessionId, storage: { directory } }
  chats.push(added)
  return added
}

function openHost(): PiDurableWakeSchedule {
  wakes?.dispose()
  wakes = new PiDurableWakeSchedule({
    chats: () => listChats(),
    mayGoOnUnattended: (sessionId) => mayGoOnUnattended(sessionId),
    isRunning: (sessionId) => running.has(sessionId),
    isAnswered: ({ sessionId }) => answered.has(sessionId),
    savedWork: () => ({
      start: async (sessionId, _key, isExplained) => {
        started.push(sessionId)
        whenStarted(sessionId, isExplained)
        return 'started'
      },
      say: async (_sessionId, _key, text) => {
        said.push(text)
        givenUp.resolve()
      }
    }),
    agentName: () => 'Agent',
    logger: { warn: vi.fn(), error: vi.fn() },
    restartDelaysMs: [0, 0, 0]
  })
  return wakes
}

/** Has every chat read by a new host, and answers with everything started until then. */
async function startedOnceAllWereRead(): Promise<string[]> {
  const secondPass = Promise.withResolvers<void>()
  whenStarted = (sessionId) => {
    if (sessionId !== 'marks-a-pass') {
      running.add(sessionId)
    } else if (started.filter((id) => id === sessionId).length === 2) {
      secondPass.resolve()
    } else {
      wakes?.ended(sessionId)
    }
  }
  chat('marks-a-pass', NOW)
  openHost()
  await secondPass.promise
  return started.filter((sessionId) => sessionId !== 'marks-a-pass')
}

it('starts only work that is due, and none another running host has', async () => {
  chat('idle', { state: 'idle' })
  chat('waits-for-a-signal', { state: 'waiting' })
  chat('waits-for-later', { state: 'waiting', at: Date.now() + 600_000 })
  chat('has-another-host', NOW, { pid: process.ppid })
  chat('already-runs', NOW)
  running.add('already-runs')
  chat('overdue', { state: 'waiting', at: Date.now() - 600_000 })
  chat('answered', { state: 'waiting', at: Date.now() + 600_000 })
  answered.add('answered')
  expect((await startedOnceAllWereRead()).toSorted()).toEqual(['answered', 'overdue'])
})

it('starts a worker that keeps dying three times, says so once, and a new host does not go on', async () => {
  chat('dies', NOW)
  whenStarted = (sessionId) => wakes?.ended(sessionId)
  openHost()
  await givenUp.promise
  expect(started).toEqual(['dies', 'dies', 'dies'])

  expect(await startedOnceAllWereRead()).toEqual(['dies', 'dies', 'dies'])
  expect(said).toEqual([expect.stringContaining('stopped 3 times in a row')])
})

it('counts from the start again once the work came to rest', async () => {
  const dies = chat('dies', NOW)
  whenStarted = (sessionId) => {
    const rests = started.length === 2 ? wakes?.settled(dies) : undefined
    Promise.resolve(rests).then(() => wakes?.ended(sessionId))
  }
  openHost()
  await givenUp.promise
  expect(started).toHaveLength(5)
})

it('stops at the first start that says why the work cannot go on', async () => {
  const blocked = chat('blocked', NOW)
  const explained: boolean[] = []
  const refused = Promise.withResolvers<void>()
  whenStarted = (_sessionId, isExplained) => {
    wakes?.cannotGoOn(blocked).then(refused.resolve, refused.reject)
    explained.push(isExplained())
  }
  openHost()
  await refused.promise
  expect(await startedOnceAllWereRead()).toEqual(['blocked'])
  expect(explained).toEqual([true])
  expect(said).toEqual([])
})

const useFakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
/** Resolves once every chat was read and the next look is planned. */
async function armed(): Promise<void> {
  while (vi.getTimerCount() === 0) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

it('holds back only the chat whose spending record cannot be read, until it can be', async () => {
  useFakeTimers()
  let isReadable = false
  mayGoOnUnattended = (sessionId) => {
    if (sessionId === 'uses-a-model' && !isReadable) {
      throw new Error('file is not a database')
    }
    return true
  }
  const due: PiDurableSchedule = { state: 'waiting', at: Date.now() - 1_000 }
  chat('uses-a-model', due)
  chat('practice', due)
  openHost()
  await armed()
  vi.advanceTimersByTime(60_000)
  await armed()
  expect(started).toEqual(['practice'])
  expect(said).toEqual([expect.stringContaining("can't read its spending record")])

  isReadable = true
  const woken = Promise.withResolvers<void>()
  whenStarted = (sessionId) => {
    running.add(sessionId)
    woken.resolve()
  }
  vi.advanceTimersByTime(60_000)
  await woken.promise
  expect(started).toEqual(['practice', 'uses-a-model'])
})

it('looks again after the chats could not be listed', async () => {
  useFakeTimers()
  chat('overdue', { state: 'waiting', at: Date.now() - 1_000 })
  listChats = () => {
    listChats = () => chats
    throw new Error('the records are locked')
  }
  const woken = Promise.withResolvers<void>()
  whenStarted = (sessionId) => {
    running.add(sessionId)
    woken.resolve()
  }
  openHost()
  await armed()
  expect(started).toEqual([])
  vi.advanceTimersByTime(60_000)
  await woken.promise
  expect(started).toEqual(['overdue'])
})

it('wakes a chat once when its time has come, also after the clock jumped', async () => {
  useFakeTimers()
  const woken = Promise.withResolvers<void>()
  whenStarted = (sessionId) => {
    running.add(sessionId)
    woken.resolve()
  }
  chat('sleeps', { state: 'waiting', at: Date.now() + 3_600_000 })
  openHost()
  await armed()
  vi.advanceTimersByTime(60_000)
  await armed()
  expect(started).toEqual([])
  // A computer that sleeps moves its clock and not its timers.
  vi.setSystemTime(Date.now() + 3_600_000)
  vi.advanceTimersByTime(60_000)
  await woken.promise
  expect(started).toEqual(['sleeps'])
})

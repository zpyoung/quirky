import { expect, vi } from 'vitest'
import type { LoopCaller } from './loop-caller'
import { createLoopRaceOperations } from './loop-race-operations'
import { LoopRaceTurns } from './loop-race-turn'
import { connect, LOOP, type RaceWorld } from './loop-race.test-support'
import { LoopService } from './loop-service'

const WAIT = { timeout: 15_000, interval: 5 }
export const PERSON: LoopCaller = { kind: 'local-cli', paneKey: null, terminalHandle: null }

/** One process of the host: the real service, driver and races over scripted agents. */
export function serve(
  world: RaceWorld,
  options: Omit<NonNullable<Parameters<typeof connect>[1]>, 'changed'> = {}
) {
  const host = connect(world, { ...options, changed: (loopId) => void service.refresh(loopId) })
  const { races, recording, runtime, store, attempts, notifications } = host
  const { sleep: _sleep, ...deps } = host.deps
  const service: LoopService = new LoopService({
    store,
    runtime,
    driverDeps: {
      ...deps,
      ...host.evidence,
      checkpoints: recording,
      raceTurns: new LoopRaceTurns({ races, attempts }),
      raceWorker: (opId) => races.worker(opId),
      verifies: (loopId) => races.verifies(loopId)
    },
    notify: (_loop, event, detail) => notifications.push({ event, detail }),
    races,
    closeDatabase: () => host.database.close(),
    now: host.evidence.now
  })
  const operations = createLoopRaceOperations({
    service,
    store,
    races,
    ownerDecisions: { assertMayResume: () => undefined },
    wake: (loopId, caller) => service.wake(loopId, caller),
    runtime
  })
  return {
    ...host,
    service,
    operations,
    /** A person asks for a race of the loop as it is now. */
    ask: () => {
      service.start()
      const expectedRevision = host.row().revisions
      return operations.startRace({ loopId: LOOP, purpose: 'apply', expectedRevision }, PERSON)
    },
    /** Runs the loop to where it asks before its second iteration. */
    workOnce: async (): Promise<void> => {
      await service.resume(LOOP, {}, PERSON)
      await vi.waitFor(() => expect(host.row().pauseReason).toBe('ask-before-next'), WAIT)
    },
    until: (isTrue: () => boolean): Promise<void> =>
      vi.waitFor(() => {
        if (!isTrue()) {
          const { state, pauseReason, pauseDetail } = host.row()
          throw new Error(`still ${state} ${pauseReason} ${pauseDetail}`)
        }
      }, WAIT),
    latestRace: () => host.raceStore.list(LOOP).at(-1)
  }
}

/** A worker script that stays at work until `finish` is called, and says when it began. */
export function heldBack() {
  let finish = (): void => undefined
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  const seen = { hasBegun: false }
  return {
    seen,
    finish: () => finish(),
    wait: async (signal: AbortSignal): Promise<void> => {
      seen.hasBegun = true
      await Promise.race([
        finished,
        new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve())
          if (signal.aborted) {
            resolve()
          }
        })
      ])
    }
  }
}

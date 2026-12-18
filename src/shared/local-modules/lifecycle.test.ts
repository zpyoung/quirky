import { describe, expect, it } from 'vitest'
import {
  createLocalModuleLifecycle,
  type LocalModuleActionLease,
  type LocalModuleLifecycle
} from './lifecycle'

type Owner = {
  tail: Promise<void>
  writes: string[]
  published: string[]
}

type Actions = {
  read: (owner: Owner, lease: LocalModuleActionLease) => string
  add: (owner: Owner, lease: LocalModuleActionLease, amount: number) => void
  write: (owner: Owner, lease: LocalModuleActionLease, gate: Promise<void>) => Promise<string>
}

function definition(label: string, closed: string[]): LocalModuleLifecycle<Actions, number> {
  return {
    stateVersion: 1,
    decodeState: (transfer) => {
      if (!transfer) {
        return 0
      }
      if (typeof transfer.value !== 'number') {
        throw new Error('Expected counter state')
      }
      return transfer.value
    },
    prepare: (count, own) => {
      own(() => {
        closed.push(label)
      })
      return {
        snapshot: () => count,
        actions: {
          read: () => `${label}:${count}`,
          add: (_owner, _lease, amount) => {
            count += amount
          },
          write: (owner, lease, gate) => {
            const request = owner.tail.then(async () => {
              await gate
              owner.writes.push(label)
              if (lease.isCurrent()) {
                owner.published.push(label)
              }
              return label
            })
            owner.tail = request.then(() => undefined)
            return request
          }
        }
      }
    }
  }
}

function setup() {
  const owner: Owner = { tail: Promise.resolve(), writes: [], published: [] }
  const closed: string[] = []
  const { bind, runtime } = createLocalModuleLifecycle(owner, definition('installed', closed))
  return {
    owner,
    closed,
    runtime,
    read: bind((actions) => actions.read),
    add: bind((actions) => actions.add),
    write: bind((actions) => actions.write)
  }
}

describe('local module lifecycle', () => {
  it('keeps queued writes on the installed owner and fences old publications after activation', async () => {
    const { owner, closed, runtime, read, add, write } = setup()
    const unblock = Promise.withResolvers<void>()
    add(5)
    const original = write(unblock.promise)
    const overlay = runtime.prepare(definition('overlay', closed))
    expect(read()).toBe('installed:5')

    const retired = overlay.activate()
    expect(read()).toBe('overlay:5')
    const next = write(Promise.resolve())
    await Promise.resolve()
    expect(owner.writes).toEqual([])
    expect(closed).toEqual([])

    unblock.resolve()
    await expect(original).resolves.toBe('installed')
    await expect(next).resolves.toBe('overlay')
    expect(owner.writes).toEqual(['installed', 'overlay'])
    expect(owner.published).toEqual(['overlay'])
    await expect(retired.settled).resolves.toEqual([])
    expect(closed).toEqual(['installed'])

    add(2)
    const restored = runtime.prepareInstalled().activate()
    expect(read()).toBe('installed:7')
    await restored.settled
    await runtime.dispose()
    expect(closed).toEqual(['installed', 'overlay', 'installed'])
  })

  it('refuses version and snapshot mismatches before preparing effects', async () => {
    const { closed, runtime, read, add } = setup()
    const prepared: string[] = []
    const overlay = definition('overlay', closed)
    const incompatible = {
      ...overlay,
      stateVersion: 2,
      decodeState: () => {
        prepared.push('version decoder')
        return 0
      },
      prepare: () => {
        prepared.push('resource acquired')
        throw new Error('Should not prepare incompatible state')
      }
    }

    add(3)
    expect(() => runtime.prepare(incompatible)).toThrow('Incompatible local module state schema')
    expect(() =>
      runtime.prepare({
        ...incompatible,
        stateVersion: 1,
        decodeState: () => {
          throw new Error('Expected a different state shape')
        }
      })
    ).toThrow('Expected a different state shape')
    expect(prepared).toEqual([])
    expect(read()).toBe('installed:3')
    expect(closed).toEqual([])
    await runtime.dispose()
  })

  it('cleans failed and discarded preparations without retiring the live revision', async () => {
    const { closed, runtime, read, add } = setup()
    const overlay = definition('overlay', closed)
    expect(() =>
      runtime.prepare({
        ...overlay,
        prepare: (_state: number, own: (cleanup: () => void) => void) => {
          own(() => {
            closed.push('failed first acquisition')
          })
          own(() => {
            closed.push('failed second acquisition')
          })
          throw new Error('Cannot finish staging')
        }
      })
    ).toThrow('Cannot finish staging')

    const abandoned = runtime.prepare(overlay)
    abandoned.discard()
    abandoned.discard()
    expect(closed).toEqual(['failed second acquisition', 'failed first acquisition', 'overlay'])
    add(4)
    expect(read()).toBe('installed:4')
    const committed = runtime.prepare(overlay).activate()
    expect(read()).toBe('overlay:4')
    await committed.settled
    await runtime.dispose()
    expect(closed).toEqual([
      'failed second acquisition',
      'failed first acquisition',
      'overlay',
      'installed',
      'overlay'
    ])
  })

  it('cancels a draining generation once and waits for its rejected operation before disposal', async () => {
    const operation = Promise.withResolvers<void>()
    const events: string[] = []
    const { runtime, bind } = createLocalModuleLifecycle(null, {
      stateVersion: 1,
      decodeState: () => undefined,
      prepare: (_state, own) => {
        own(() => {
          events.push('closed')
        })
        return {
          snapshot: () => undefined,
          actions: {
            start: (_owner: null, lease: LocalModuleActionLease) => {
              lease.signal.addEventListener('abort', () => {
                events.push('canceled')
              })
              return operation.promise
            }
          }
        }
      }
    })
    const start = bind((actions) => actions.start)
    const running = start()
    const retired = runtime.prepareInstalled().activate()
    retired.cancel()
    retired.cancel()
    await Promise.resolve()
    expect(events).toEqual(['canceled'])

    operation.reject(new Error('Operation canceled'))
    await expect(running).rejects.toThrow('Operation canceled')
    await retired.settled
    expect(events).toEqual(['canceled', 'closed'])
    await runtime.dispose()
    await runtime.dispose()
    expect(events).toEqual(['canceled', 'closed', 'closed'])
  })
})

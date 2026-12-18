import { describe, expect, it } from 'vitest'
import { createLocalModuleLifecycle } from '../../src/shared/local-modules/lifecycle.ts'
import { registerState, stageState } from '../module-lab/state-runtime.js'

function definition(label, disposed) {
  return {
    stateVersion: 1,
    decodeState: (transfer) => {
      const count = transfer ? transfer.value : 0
      if (!Number.isInteger(count)) {
        throw new Error('Invalid counter state')
      }
      return count
    },
    prepare: (state, own) => {
      let count = state
      own(() => disposed.push(label))
      return {
        snapshot: () => count,
        actions: {
          view: () => `${label}:${count}`,
          increment: (_owner, _lease, delta) => {
            count += delta
          }
        }
      }
    }
  }
}

function install(id, disposed) {
  const installed = definition('installed', disposed)
  const { bind, runtime } = createLocalModuleLifecycle(null, installed)
  registerState(id, runtime)
  return {
    namespace: { localModuleLifecycle: installed },
    runtime,
    view: bind((actions) => actions.view),
    increment: bind((actions) => actions.increment)
  }
}

describe('local module state staging', () => {
  it('uses the staged namespace until a true restore transfers state back to installed code', async () => {
    const id = 'src/state-with-dependencies.ts'
    const disposed = []
    const { namespace, runtime, view, increment } = install(id, disposed)
    const overlay = { localModuleLifecycle: definition('overlay', disposed) }
    const updatedDependency = { localModuleLifecycle: definition('updated dependency', disposed) }
    try {
      increment(5)
      const prepared = stageState(id, namespace, overlay)
      expect(view()).toBe('installed:5')
      prepared.commit()
      expect(view()).toBe('overlay:5')
      increment(2)

      stageState(id, overlay, updatedDependency).commit()
      expect(view()).toBe('updated dependency:7')
      increment(3)

      stageState(id, updatedDependency, undefined).commit()
      expect(view()).toBe('installed:10')
    } finally {
      await runtime.dispose('drain')
    }
    expect(disposed).toEqual(['installed', 'overlay', 'updated dependency', 'installed'])
  })

  it('discards a staged implementation if another module requires a host reload', async () => {
    const firstId = 'src/first-state-boundary.ts'
    const secondId = 'src/second-state-boundary.ts'
    const firstDisposed = []
    const secondDisposed = []
    const first = install(firstId, firstDisposed)
    const second = install(secondId, secondDisposed)
    const overlay = { localModuleLifecycle: definition('overlay', firstDisposed) }
    const incompatible = {
      localModuleLifecycle: { ...definition('incompatible', secondDisposed), stateVersion: 2 }
    }
    try {
      first.increment(2)
      second.increment(4)
      const candidate = stageState(firstId, first.namespace, overlay)
      try {
        expect(() => stageState(secondId, second.namespace, incompatible)).toThrow(
          'Incompatible local module state schema'
        )
      } finally {
        candidate.discard()
      }
      expect(firstDisposed).toEqual(['overlay'])
      expect(secondDisposed).toEqual([])
      expect(first.view()).toBe('installed:2')
      expect(second.view()).toBe('installed:4')

      first.increment(1)
      stageState(firstId, first.namespace, overlay).commit()
      expect(first.view()).toBe('overlay:3')
    } finally {
      await Promise.all([first.runtime.dispose('drain'), second.runtime.dispose('drain')])
    }
  })

  it('snapshots live dependencies but decodes and prepares against staged dependencies', async () => {
    const id = 'src/state-using-dependency.ts'
    let dependency = 'live'
    const withStaged = (callback) => {
      const previous = dependency
      dependency = 'candidate'
      try {
        return callback()
      } finally {
        dependency = previous
      }
    }
    const installed = {
      stateVersion: 1,
      decodeState: () => undefined,
      prepare: () => ({
        snapshot: () => dependency,
        actions: { view: () => 'installed' }
      })
    }
    const candidate = {
      get localModuleLifecycle() {
        return Object.freeze({
          stateVersion: dependency === 'candidate' ? 1 : 2,
          decodeState: ({ value }) => `${value} decoded in ${dependency}`,
          prepare: (state) => {
            const view = `${state}, prepared in ${dependency}`
            return { snapshot: () => state, actions: { view: () => view } }
          }
        })
      }
    }
    const { bind, runtime } = createLocalModuleLifecycle(null, installed)
    const view = bind((actions) => actions.view)
    registerState(id, runtime)
    try {
      const replacement = stageState(id, { localModuleLifecycle: installed }, candidate, withStaged)
      expect(view()).toBe('installed')
      replacement.commit()
      expect(view()).toBe('live decoded in candidate, prepared in candidate')
      expect(dependency).toBe('live')
    } finally {
      await runtime.dispose('drain')
    }
  })

  it('rejects stateful code without an installed owner instead of silently ignoring it', () => {
    const id = 'src/new-state-boundary.ts'
    const overlay = { localModuleLifecycle: definition('new', []) }
    expect(() => stageState(id, undefined, overlay)).toThrow(
      `Cannot hot-swap ${id}: no installed state owner; host reload required`
    )
  })
})

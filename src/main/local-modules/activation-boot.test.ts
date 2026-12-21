import { describe, expect, it, vi } from 'vitest'
import type { LocalModuleSnapshot } from '../../shared/local-modules/artifacts'
import type { LocalModuleWindowEntry } from '../../shared/local-modules/activation-plan'
import { createActivation } from './activation'
import type { LocalModuleArtifactStore } from './artifact-store'
import type { BindingVersion } from './binding-state'
import type { LocalModuleGraphPlan } from './graph-plan'

vi.mock('./worker-router', () => ({
  resetWorkers: vi.fn(),
  stageWorkers: vi.fn(async () => ({ commit: vi.fn(), discard: vi.fn() }))
}))

type Module = LocalModuleGraphPlan['modules'][number]
const PLAN_A = 'a'.repeat(64)
const PLAN_B = 'b'.repeat(64)

function module(id: string, kind: Module['kind'], digest: string): Module {
  // SAFETY: the activation only reads id, kind and digest from published modules
  return { id, kind, digest } as Module
}

function setup() {
  const reboots: LocalModuleWindowEntry[][] = []
  const published: LocalModuleSnapshot[] = []
  const artifacts = {
    publish: (revision: number, modules: readonly Module[]) => ({ revision, modules }),
    disconnect: vi.fn(),
    dispose: vi.fn()
  }
  const activation = createActivation({
    // SAFETY: the activation only calls publish, disconnect and dispose on the store
    artifacts: artifacts as unknown as LocalModuleArtifactStore,
    windows: () => [],
    publish: (snapshot) => published.push(snapshot),
    reboot: (entries) => reboots.push([...entries])
  })
  async function publish(
    modules: Module[],
    boot?: LocalModuleSnapshot['boot'],
    bootModules?: ReadonlySet<string>
  ): Promise<void> {
    // SAFETY: install reads only build.modules from each binding version
    const version = { build: { modules } } as unknown as BindingVersion
    const plan: LocalModuleGraphPlan = {
      modules,
      impacted: [],
      chatOverride: false,
      bindingIdsByModule: new Map(),
      ...(boot ? { boot } : {})
    }
    await activation.apply(
      new Map([['binding', version]]),
      plan,
      () => true,
      () => {},
      bootModules
    )
    await Promise.resolve()
  }
  return { activation, publish, reboots, published }
}

describe('booted window entries', () => {
  it('keeps every booted entry selected across unrelated publications', async () => {
    const { publish, published } = setup()
    await publish([module('index-root', 'root', '1')], { planId: PLAN_A, entries: ['index'] })
    await publish([module('index-root', 'root', '1'), module('popout-root', 'root', '2')], {
      planId: PLAN_B,
      entries: ['popout']
    })
    await publish([
      module('index-root', 'root', '1'),
      module('popout-root', 'root', '2'),
      module('helper', 'helper', '3')
    ])

    expect(published.at(-1)?.boot?.entries.toSorted()).toEqual(['index', 'popout'])
    // each window keeps the plan it booted with, so a later boot elsewhere never stalls it
    expect(published.at(-1)?.boot?.plans).toEqual({ index: PLAN_A, popout: PLAN_B })
  })

  it('reboots every booted entry on reset', async () => {
    const { activation, publish, reboots } = setup()
    await publish([module('index-root', 'root', '1')], { planId: PLAN_A, entries: ['index'] })
    await publish([module('index-root', 'root', '1'), module('popout-root', 'root', '2')], {
      planId: PLAN_B,
      entries: ['popout']
    })

    activation.reset()
    await Promise.resolve()

    expect(reboots.flat().toSorted()).toEqual(['index', 'popout'])
  })

  it('reboots an entry whose booted helper was revoked', async () => {
    const { publish, reboots, published } = setup()
    await publish([module('helper', 'helper', '1')], { planId: PLAN_A, entries: ['index'] })
    await publish([module('other', 'helper', '2')])

    expect(reboots).toEqual([['index']])
    expect(published.at(-1)?.boot).toBeUndefined()
  })

  it('keeps a booted window when a live overlay the boot did not need detaches', async () => {
    const { publish, reboots, published } = setup()
    await publish(
      [module('store-helper', 'helper', '1'), module('panel', 'component', '2')],
      { planId: PLAN_A, entries: ['index'] },
      new Set(['store-helper'])
    )
    await publish([module('store-helper', 'helper', '1')])

    expect(reboots).toEqual([])
    expect(published.at(-1)?.boot?.entries).toEqual(['index'])
    await publish([])
    expect(reboots).toEqual([['index']])
  })

  it('does not reboot when a booted helper refreshes in place', async () => {
    const { publish, reboots } = setup()
    await publish([module('helper', 'helper', '1')], { planId: PLAN_A, entries: ['index'] })
    await publish([module('helper', 'helper', '2')])

    expect(reboots).toEqual([])
  })
})

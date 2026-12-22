import { existsSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../shared/stable-pane-id'
import { AgentHookServer, PANE_KEY_ALIASES_MAX } from './server'
import { GOOD_PANE, PANE } from './server.test-fixtures'
import { restartableHookServers } from './hook-server-restart-fixture'
import { postHook } from './hook-status-row-fixture'

const SOURCE = makePaneKey('tab-source', '11111111-1111-4111-8111-111111111111')
const TARGET = makePaneKey('tab-target', '22222222-2222-4222-8222-222222222222')
const FINAL = makePaneKey('tab-final', '33333333-3333-4333-8333-333333333333')
const SIBLING = makePaneKey('tab-target', '44444444-4444-4444-8444-444444444444')

describe('AgentHookServer pane authority', () => {
  it('keeps physical hooks routed after the source tab closes and suppresses them after owner retire', () => {
    const server = new AgentHookServer()
    server.ingestTerminalStatus({
      paneKey: SOURCE,
      tabId: 'tab-source',
      worktreeId: 'wt-1',
      payload: { state: 'working', prompt: 'source' }
    })

    server.transferPaneAuthority(SOURCE, TARGET, 'pty-1')
    server.dropStatusEntriesByTabPrefix('tab-source')
    server.ingestTerminalStatus({
      paneKey: SOURCE,
      tabId: 'tab-source',
      worktreeId: 'wt-1',
      payload: { state: 'working', prompt: 'after source close' }
    })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: TARGET,
        tabId: 'tab-target',
        prompt: 'after source close'
      })
    ])

    server.ingestTerminalStatus({
      paneKey: SIBLING,
      tabId: 'tab-target',
      worktreeId: 'wt-1',
      payload: { state: 'working', prompt: 'sibling' }
    })
    server.retirePaneAuthority(TARGET)
    server.ingestTerminalStatus({
      paneKey: SOURCE,
      tabId: 'tab-source',
      worktreeId: 'wt-1',
      payload: { state: 'done', prompt: 'too late' }
    })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: SIBLING, prompt: 'sibling' })
    ])
  })

  // A pane move is announced by main and again by the renderer; the repeat must change nothing.
  it('ignores a transfer that is already in place', () => {
    const server = new AgentHookServer()
    const listener = vi.fn()
    server.setPaneKeyAliasPersistenceListener(listener)

    server.transferPaneAuthority(SOURCE, TARGET, 'pty-1', 10, { authorityVerified: true })
    server.transferPaneAuthority(SOURCE, TARGET, 'pty-1', 20)
    server.transferPaneAuthority(SOURCE, TARGET, undefined, 30)

    expect(listener).toHaveBeenCalledOnce()
    server.transferPaneAuthority(SOURCE, TARGET, 'pty-2', 40)
    expect(listener).toHaveBeenLastCalledWith([
      { legacyPaneKey: SOURCE, stablePaneKey: TARGET, ptyId: 'pty-2', updatedAt: 40 }
    ])
  })

  it('persists one physical alias while chained transfers advance its owner', () => {
    const server = new AgentHookServer()
    const listener = vi.fn()
    server.setPaneKeyAliasPersistenceListener(listener)

    server.transferPaneAuthority(SOURCE, TARGET, 'pty-1', 10)
    server.transferPaneAuthority(TARGET, FINAL, 'pty-1', 20)

    expect(listener).toHaveBeenLastCalledWith([
      {
        legacyPaneKey: SOURCE,
        stablePaneKey: FINAL,
        ptyId: 'pty-1',
        updatedAt: 20
      }
    ])
  })

  it('requires live PTY ownership for a first transfer and trusts the chained alias afterward', () => {
    const server = new AgentHookServer()

    server.ingestTerminalStatus({
      paneKey: SOURCE,
      tabId: 'tab-source',
      worktreeId: 'wt-1',
      payload: { state: 'working', prompt: 'unverified source' }
    })

    expect(server.canTransferPaneAuthority(SOURCE, undefined, () => false)).toBe(false)
    expect(server.canTransferPaneAuthority(SOURCE, 'pty-1', () => false)).toBe(false)
    expect(
      server.canTransferPaneAuthority(SOURCE, 'pty-1', (paneKey, ptyId) => {
        return paneKey === SOURCE && ptyId === 'pty-1'
      })
    ).toBe(true)

    server.transferPaneAuthority(SOURCE, TARGET, 'pty-1')
    expect(server.canTransferPaneAuthority(TARGET, undefined, () => false)).toBe(true)
    expect(server.canTransferPaneAuthority(TARGET, 'pty-1', () => false)).toBe(true)
    expect(server.canTransferPaneAuthority(TARGET, 'other-pty', () => false)).toBe(false)
  })

  it('does not treat registered or restored aliases as verified authority', () => {
    const registered = new AgentHookServer()
    registered.registerPaneKeyAlias('tab-source:0', SOURCE, 'pty-1')

    expect(registered.canTransferPaneAuthority(SOURCE, undefined, () => false)).toBe(false)
    expect(registered.canTransferPaneAuthority(SOURCE, 'pty-1', () => false)).toBe(false)
    expect(
      registered.canTransferPaneAuthority(SOURCE, 'pty-1', (paneKey, ptyId) => {
        return paneKey === 'tab-source:0' && ptyId === 'pty-1'
      })
    ).toBe(true)

    const restored = new AgentHookServer()
    restored.transferPaneAuthority(SOURCE, TARGET, 'pty-1', 10, { authorityVerified: false })
    expect(restored.canTransferPaneAuthority(TARGET, undefined, () => false)).toBe(false)
    expect(restored.canTransferPaneAuthority(TARGET, 'pty-1', () => false)).toBe(false)
    expect(
      restored.canTransferPaneAuthority(TARGET, 'pty-1', (paneKey, ptyId) => {
        return paneKey === TARGET && ptyId === 'pty-1'
      })
    ).toBe(true)
    restored.transferPaneAuthority(TARGET, FINAL, 'pty-1', 20)
    expect(restored.canTransferPaneAuthority(FINAL, undefined, () => false)).toBe(true)
  })

  it('prefers a spawn-verified legacy alias over an earlier migration fallback', () => {
    const server = new AgentHookServer()
    server.registerPaneKeyAlias('tab-source:0', SOURCE, 'pty-1')
    server.registerPaneKeyAlias('tab-source:1', SOURCE, 'pty-1', 20, {
      authorityVerified: true
    })

    expect(server.canTransferPaneAuthority(SOURCE, undefined, () => false)).toBe(true)
    expect(server.canTransferPaneAuthority(SOURCE, 'pty-1', () => false)).toBe(true)
  })

  it('bounds persisted aliases by evicting the oldest authority', () => {
    const server = new AgentHookServer()
    const listener = vi.fn()
    server.setPaneKeyAliasPersistenceListener(listener)

    for (let index = 0; index <= PANE_KEY_ALIASES_MAX; index += 1) {
      const suffix = index.toString(16).padStart(12, '0')
      server.transferPaneAuthority(
        makePaneKey(`source-${index}`, `00000000-0000-4000-8000-${suffix}`),
        makePaneKey(`target-${index}`, `10000000-0000-4000-8000-${suffix}`),
        `pty-${index}`,
        index + 1
      )
    }

    const persisted = listener.mock.calls.at(-1)?.[0]
    expect(persisted).toHaveLength(PANE_KEY_ALIASES_MAX)
    expect(persisted).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ legacyPaneKey: expect.stringContaining('source-0:') })
      ])
    )
  })
})

const REMINTED = '$$MFRGGZDFMY:L$$'
const FOREIGN = '$$ONXW2ZJAON:L$$'

describe('reminted $$ pane keys on the OMP hook pipeline', () => {
  const hooks = restartableHookServers('quirky-reminted-pane-')

  const beforeAgent = (prompt: string) => ({ hook_event_name: 'before_agent_start', prompt })
  const omp = (
    server: AgentHookServer,
    payload: Record<string, unknown>,
    overrides: { paneKey?: string; tabId?: string; launchToken?: string } = {}
  ) => postHook(server, payload, 'omp', overrides)

  const ompRow = (state: 'working' | 'done', prompt: string) => [
    expect.objectContaining({ paneKey: PANE, tabId: 'tab-1', state, prompt, agentType: 'omp' })
  ]

  it('routes a reminted $$ key to its canonical pane and settles at done', async () => {
    const server = await hooks.start()
    server.registerPaneKeyAlias(REMINTED, PANE, 'pty-remint')
    const remint = { paneKey: REMINTED, launchToken: 'launch-remint' }
    await omp(server, beforeAgent('finish the reminted pane'), remint)
    await omp(server, { hook_event_name: 'agent_end' }, remint)

    expect(server.getStatusSnapshot()).toEqual(ompRow('done', 'finish the reminted pane'))
    server.flushStatusPersistSync()
    expect(existsSync(hooks.lastStatusPath())).toBe(true)
    const file = hooks.readLastStatus()
    expect(file.entries[PANE]?.payload.state).toBe('done')
    expect(file.entries[REMINTED]).toBeUndefined()
  })

  it('leaves a canonical UUID pane key on the same path', async () => {
    const server = await hooks.start()
    await omp(server, beforeAgent('canonical omp'))
    await omp(server, { hook_event_name: 'agent_end' })

    expect(server.getStatusSnapshot()).toEqual(ompRow('done', 'canonical omp'))
  })

  it('does not let a foreign reminted key stamp another pane', async () => {
    const server = await hooks.start()
    server.registerPaneKeyAlias(REMINTED, PANE, 'pty-remint')
    await omp(server, beforeAgent('owned turn'), { paneKey: REMINTED })
    await omp(
      server,
      { hook_event_name: 'agent_end', prompt: 'stolen done' },
      { paneKey: FOREIGN, tabId: 'tab-1' }
    )

    expect(server.getStatusSnapshot()).toEqual(ompRow('working', 'owned turn'))
  })

  // Why: spawn A then spawn B can share one $$ token in env with different tab/leaf.
  // Overwriting would let leftover remint posts stamp spawn B's pane.
  it.each([
    {
      name: 'does not rebind a reminted token onto a different pane',
      options: { authorityVerified: true },
      prompt: 'owned remint turn'
    },
    {
      name: 'does not let a later persist row rebind a reminted token',
      options: { overwriteExisting: false },
      prompt: 'restored remint'
    }
  ])('$name', async ({ options, prompt }) => {
    const server = await hooks.start()
    server.registerPaneKeyAlias(REMINTED, PANE, 'pty-a', 10, { authorityVerified: true })
    server.registerPaneKeyAlias(REMINTED, GOOD_PANE, 'pty-b', 20, options)
    await omp(server, beforeAgent(prompt), { paneKey: REMINTED, tabId: 'tab-good' })

    expect(server.getStatusSnapshot()).toEqual(ompRow('working', prompt))
  })

  it('updates the remint alias pty when the destination pane is unchanged', () => {
    const server = new AgentHookServer()
    const listener = vi.fn()
    server.setPaneKeyAliasPersistenceListener(listener)
    server.registerPaneKeyAlias(REMINTED, PANE, 'pty-a', 10, { authorityVerified: true })
    server.registerPaneKeyAlias(REMINTED, PANE, 'pty-b', 20, { authorityVerified: true })
    expect(listener).toHaveBeenLastCalledWith([
      expect.objectContaining({
        legacyPaneKey: REMINTED,
        stablePaneKey: PANE,
        ptyId: 'pty-b',
        updatedAt: 20
      })
    ])
  })
})

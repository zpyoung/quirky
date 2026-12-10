import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../shared/constants'
import {
  DESKTOP_BROWSER_BRIDGE_LIST_STOPPED_HOSTS_CHANNEL,
  DESKTOP_BROWSER_BRIDGE_SET_HOST_STOPPED_CHANNEL
} from '../../shared/desktop-browser-bridge-host-control-contract'
import type { SshTarget } from '../../shared/ssh-types'
import {
  getSshTarget,
  getSshTargets,
  updateSshTarget
} from '../persistence/leasing-ssh-ptys/ssh-target-state'
import { registerDesktopBrowserBridgeHostControlIpc } from './desktop-browser-bridge-host-control'
import { setDesktopBrowserBridgeControl } from './desktop-browser-bridge-reconcile'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => handlers.delete(channel)
  }
}))

const recipeTarget: SshTarget = {
  id: 'runtime-ssh-recipe',
  label: 'Recipe VM',
  host: 'vm.test',
  port: 22,
  username: 'dev',
  owner: { type: 'on-demand-runtime', runtimeId: 'recipe' }
}

function fixture() {
  const state = getDefaultPersistedState('/synthetic')
  state.sshTargets = [{ ...recipeTarget }]
  const { promise: saved, resolve: acknowledge } = Promise.withResolvers<void>()
  const store = {
    getSshTarget: (id: string) => getSshTarget(state, id),
    getSshTargets: () => getSshTargets(state),
    updateSshTarget: (id: string, updates: Partial<Omit<SshTarget, 'id'>>) =>
      updateSshTarget(
        { state, protectedSecrets: { removeRetainedBlob: () => {} }, scheduleSave: () => {} },
        id,
        updates
      ),
    flushPendingOrThrowAsync: () => saved
  }
  const contents = { mainFrame: {} }
  const window = { webContents: contents, isDestroyed: () => false }
  // SAFETY: the IPC guard only reads these two BrowserWindow members.
  registerDesktopBrowserBridgeHostControlIpc(
    () => window as unknown as BrowserWindow,
    () => store
  )
  const desktop = { sender: contents, senderFrame: contents.mainFrame }
  const setStopped = handlers.get(DESKTOP_BROWSER_BRIDGE_SET_HOST_STOPPED_CHANNEL)!
  const listStopped = handlers.get(DESKTOP_BROWSER_BRIDGE_LIST_STOPPED_HOSTS_CHANNEL)!
  return { store, acknowledge, desktop, setStopped, listStopped }
}

afterEach(() => {
  handlers.clear()
  setDesktopBrowserBridgeControl(null)
})

describe('SSH browser control IPC', () => {
  it('rejects other windows and child frames without changing the target', async () => {
    const { store, desktop, setStopped } = fixture()
    const foreignSender = { mainFrame: {} }
    await expect(
      setStopped(
        { sender: foreignSender, senderFrame: foreignSender.mainFrame },
        recipeTarget.id,
        true
      )
    ).rejects.toThrow('desktop window')
    await expect(
      setStopped({ ...desktop, senderFrame: {} }, recipeTarget.id, true)
    ).rejects.toThrow('desktop window')
    expect(store.getSshTarget(recipeTarget.id)?.desktopBrowserControlStopped).toBeUndefined()
  })

  it('reconciles from the stored stop before acknowledging it and can explicitly re-enable a recipe host', async () => {
    const { store, acknowledge, desktop, setStopped, listStopped } = fixture()
    const atReconcile: (true | undefined)[] = []
    setDesktopBrowserBridgeControl({
      reconcile: () => {
        atReconcile.push(store.getSshTarget(recipeTarget.id)?.desktopBrowserControlStopped)
      },
      resetEnvironment: () => {}
    })
    const stop = Promise.resolve(setStopped(desktop, recipeTarget.id, true))
    const completed = vi.fn()
    void stop.then(completed)
    await Promise.resolve()
    expect(atReconcile).toEqual([true])
    expect(completed).not.toHaveBeenCalled()
    expect(listStopped(desktop)).toEqual([{ targetId: recipeTarget.id, hostLabel: 'Recipe VM' }])

    acknowledge()
    await stop
    await setStopped(desktop, recipeTarget.id, false)

    expect(listStopped(desktop)).toEqual([])
    expect(atReconcile).toEqual([true, undefined])
    expect(store.getSshTarget(recipeTarget.id)?.allowRemoteCliControl).toBeUndefined()
  })
})

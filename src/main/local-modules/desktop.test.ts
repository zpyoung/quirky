import { EventEmitter } from 'node:events'
import type { MessageBoxOptions, WebContents, WebFrameMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalModuleAck, LocalModuleSnapshot } from '../../shared/local-modules/artifacts'
import {
  LOCAL_MODULES_CHANNELS as channels,
  type LocalModuleCommand,
  type LocalModuleResult,
  type LocalModuleWindowStatus
} from '../../shared/local-modules/control'
import type { LocalModuleCoordinatorOptions } from './coordinator'
import { startLocalModules } from './desktop'
import type { installLocalModuleProtocol } from './module-protocol'

type Entry = NonNullable<LocalModuleWindowStatus['entry']>
type Request = { sender: Contents; senderFrame: Frame | null }
type Handler = (event: Request, payload?: unknown) => unknown
type Failure = { contents: Contents; reason: 'gone' | 'hung' | 'apply' }

const host = vi.hoisted(() => ({
  invokes: new Map<string, Handler>(),
  events: new Map<string, Handler>(),
  entries: new Map<Contents, Entry>(),
  windowCreated:
    vi.fn<(event: string, handler: (event: unknown, window: Window) => void) => void>(),
  willQuit: vi.fn<(event: string, handler: () => void) => void>(),
  coordinator: vi.fn<(options: LocalModuleCoordinatorOptions) => void>(),
  installProtocol: vi.fn<typeof installLocalModuleProtocol>(),
  command: vi.fn<(command: LocalModuleCommand) => Promise<LocalModuleResult>>(),
  snapshot: vi.fn<(id: number) => LocalModuleSnapshot>(),
  acknowledge: vi.fn<(id: number, ack: LocalModuleAck) => void>(),
  disconnect: vi.fn<(id: number) => void>(),
  recover: vi.fn<(failure?: Failure) => void>(),
  serve: vi.fn<
    (
      profile: string,
      instance: string,
      command: (payload: unknown) => Promise<LocalModuleResult>
    ) => () => void
  >(() => vi.fn()),
  prompt: vi.fn<(owner: unknown, options?: MessageBoxOptions) => Promise<{ response: number }>>(),
  approvalOwner: vi.fn<() => Window | null>(),
  enabled: true
}))

vi.mock('electron', () => ({
  app: { on: host.windowCreated, once: host.willQuit, removeListener: vi.fn() },
  dialog: { showMessageBox: host.prompt },
  ipcMain: {
    handle: (channel: string, handler: Handler) => host.invokes.set(channel, handler),
    on: (channel: string, handler: Handler) => host.events.set(channel, handler),
    removeHandler: (channel: string) => host.invokes.delete(channel),
    removeListener: (channel: string) => host.events.delete(channel)
  },
  session: { defaultSession: {}, fromPartition: (partition: string) => ({ partition }) }
}))
vi.mock('../ipc/ui', () => ({ getTrustedUIRendererWindow: host.approvalOwner }))
vi.mock('./cli-socket', () => ({ serveLocalModules: host.serve }))
vi.mock('./module-protocol', () => ({ installLocalModuleProtocol: host.installProtocol }))
vi.mock('./mode', () => ({
  createModuleMode: () => ({
    enabled: () => host.enabled,
    mode: vi.fn(),
    recover: (failure?: Failure) => {
      host.enabled = false
      host.recover(failure)
    },
    dispose: vi.fn()
  }),
  desktopEntryPath: (fileName: string) =>
    `/Applications/Quirky Test.app/Contents/Resources/app.asar/out/renderer/${fileName}`,
  isLocalModulesAvailable: () => true,
  LOCAL_MODULE_AUXILIARY_PARTITIONS: {
    popout: 'quirky-dashboard-popout',
    space: 'quirky-workspace-space-window'
  },
  registeredDesktopEntry: (contents: Contents) => host.entries.get(contents)
}))
vi.mock('./coordinator', () => ({
  createLocalModuleCoordinator: (options: LocalModuleCoordinatorOptions) => {
    host.coordinator(options)
    return {
      command: host.command,
      snapshot: host.snapshot,
      acknowledge: host.acknowledge,
      disconnect: host.disconnect,
      dispose: vi.fn()
    }
  }
}))

const renderer = 'file:///Applications/Quirky%20Test.app/Contents/Resources/app.asar/out/renderer/'
const profile = '/Users/developer/Library/Application Support/Quirky/profiles/local'
const statusRequest = { action: 'status' }
const snapshot = (revision: number): LocalModuleSnapshot => ({
  revision,
  chatOverride: false,
  modules: []
})

class Frame {
  detached = false
  isDestroyed = () => false
  send = vi.fn()

  constructor(public url: string) {}
}

class Contents extends EventEmitter {
  url = ''
  mainFrame = new Frame('')
  isDestroyed = () => false
  getType = () => 'window'
  getURL = () => this.url

  constructor(readonly id: number) {
    super()
  }

  navigate(url: string): void {
    this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false })
    this.mainFrame = new Frame(url)
    this.url = url
    this.emit('did-navigate', {}, url)
  }
}

class Window extends EventEmitter {
  constructor(readonly webContents: Contents) {
    super()
  }
}

function open(id: number, url: string, entry?: Entry): Window {
  const window = new Window(new Contents(id))
  const created = host.windowCreated.mock.calls[0]?.[1]
  if (!created) {
    throw new Error('BrowserWindow observer not installed')
  }
  created({}, window)
  if (entry) {
    host.entries.set(window.webContents, entry)
  }
  window.webContents.navigate(url)
  return window
}

function ports(): LocalModuleCoordinatorOptions {
  const options = host.coordinator.mock.calls[0]?.[0]
  if (!options) {
    throw new Error('Local module coordinator not installed')
  }
  return options
}

async function invoke(
  channel: string,
  sender: Contents,
  payload?: unknown,
  senderFrame: Frame | null = sender.mainFrame
): Promise<unknown> {
  const handle = host.invokes.get(channel)
  if (!handle) {
    throw new Error(`IPC not installed: ${channel}`)
  }
  return handle({ sender, senderFrame }, payload)
}

describe('desktop local module control', () => {
  let current: LocalModuleSnapshot

  function statusResult(): LocalModuleResult {
    return {
      status: {
        enabled: host.enabled,
        available: true,
        instance: ports().instance,
        revision: current.revision,
        bindings: [],
        windows: ports().windows()
      }
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    host.entries.clear()
    host.approvalOwner.mockReturnValue(null)
    host.enabled = true
    current = snapshot(1)
    host.snapshot.mockImplementation(() => current)
    host.command.mockImplementation(async () => statusResult())
    startLocalModules(profile)
  })

  afterEach(() => {
    host.willQuit.mock.calls[0]?.[1]()
  })

  it('rejects auxiliary windows, lookalike files, and non-main frames for commands', async () => {
    const main = open(1, `${renderer}index.html?route=developer#local-modules`, 'index').webContents
    const popout = open(2, `${renderer}local-popout.html`, 'popout').webContents
    const unregistered = open(3, `${renderer}index.html`).webContents
    const lookalike = open(4, 'file:///tmp/out/renderer/index.html', 'index').webContents
    const foreignFrame = new Frame(main.getURL())

    for (const request of [
      invoke(channels.command, popout, statusRequest),
      invoke(channels.command, unregistered, statusRequest),
      invoke(channels.command, lookalike, statusRequest),
      invoke(channels.command, main, statusRequest, foreignFrame),
      invoke(channels.command, main, statusRequest, null)
    ]) {
      await expect(request).rejects.toThrow('Untrusted local modules command')
    }
    main.mainFrame.url = 'https://example.test/index.html'
    await expect(invoke(channels.command, main, statusRequest)).rejects.toThrow('Untrusted')
    expect(host.command).not.toHaveBeenCalled()

    main.mainFrame.url = main.getURL()
    await expect(invoke(channels.command, main, statusRequest)).resolves.toMatchObject({
      status: { instance: `desktop-${process.pid}` }
    })
    await expect(invoke(channels.snapshot, main)).rejects.toThrow(
      'Untrusted local modules snapshot'
    )
  })

  it('admits no forged approval and only grants the scope presented to native confirmation', async () => {
    const main = open(1, `${renderer}local-index.html`, 'index')
    const cli = host.serve.mock.calls[0]?.[2]
    if (!cli) {
      throw new Error('CLI socket did not register the desktop command')
    }
    const selection = 'src/renderer/src/components/sidebar/SidebarFilter.tsx'
    const root = '/Users/developer/feature checkout'
    const forged = { action: 'attach', root, selection, approved: true }
    await expect(cli(forged)).rejects.toThrow('Invalid local modules command')
    await expect(invoke(channels.command, main.webContents, forged)).rejects.toThrow('Invalid')
    expect(host.command).not.toHaveBeenCalled()
    expect(host.prompt).not.toHaveBeenCalled()

    host.approvalOwner.mockReturnValue(main)
    host.prompt.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 })
    await expect(
      ports().approve(root, selection, [selection], ['src/renderer/src/App.tsx'])
    ).resolves.toBe(false)
    await expect(ports().approve(root, selection, [selection], [])).resolves.toBe(true)
    expect(host.prompt).toHaveBeenCalledWith(
      main,
      expect.objectContaining({
        detail: expect.stringContaining(`Root: ${root}\nSelection: ${selection}`),
        defaultId: 0,
        cancelId: 0
      })
    )
  })

  it('arms delivery before the first navigation and retires the old document on reload', async () => {
    // Chromium chooses its protocol factories before the first snapshot IPC can run.
    const installed = host.installProtocol.mock.calls[0]
    if (!installed) {
      throw new Error('Artifact protocol must be armed before the companion can navigate')
    }
    const [, authorize] = installed
    const canLoad = (contents: Contents, frame = contents.mainFrame, entry: Entry = 'index') =>
      authorize(contents as unknown as WebContents, frame as unknown as WebFrameMain, entry)

    const main = open(1, `${renderer}local-index.html`, 'index').webContents
    const popout = open(2, `${renderer}local-popout.html`, 'popout').webContents
    const unregistered = open(3, `${renderer}local-index.html`).webContents
    const wrongEntry = open(4, `${renderer}local-space.html`, 'popout').webContents
    const ack = host.events.get(channels.acknowledge)
    if (!ack) {
      throw new Error('Acknowledgement listener not installed')
    }
    await expect(invoke(channels.snapshot, unregistered)).rejects.toThrow('Untrusted')
    await expect(invoke(channels.snapshot, wrongEntry)).rejects.toThrow('Untrusted')
    await expect(
      invoke(channels.snapshot, main, undefined, new Frame(main.getURL()))
    ).rejects.toThrow('Untrusted')
    expect(canLoad(main)).toBe(false)
    await expect(invoke(channels.snapshot, main)).resolves.toEqual(snapshot(1))
    await expect(invoke(channels.snapshot, popout)).resolves.toEqual(snapshot(1))
    expect(canLoad(main)).toBe(true)
    expect(canLoad(popout, popout.mainFrame, 'popout')).toBe(true)
    expect(canLoad(popout)).toBe(false)
    expect(canLoad(main, new Frame(main.getURL()))).toBe(false)

    // Starting a blocked external navigation does not retire the existing window document.
    main.emit('did-start-navigation', {
      url: 'https://example.test',
      isMainFrame: true,
      isSameDocument: false
    })
    main.emit('did-stop-loading')
    current = snapshot(2)
    ports().publish(current)
    const retired = main.mainFrame
    expect(canLoad(main, retired)).toBe(true)
    expect(retired.send).toHaveBeenCalledWith(channels.snapshotChanged, current)
    expect(popout.mainFrame.send).toHaveBeenCalledWith(channels.snapshotChanged, current)

    main.navigate(`${renderer}local-index.html`)
    expect(canLoad(main, retired)).toBe(false)
    expect(canLoad(main)).toBe(false)
    expect(ports().windows()).toEqual([{ id: 2, entry: 'popout' }])
    expect(host.disconnect).toHaveBeenCalledWith(1)
    current = snapshot(3)
    ports().publish(current)
    expect(main.mainFrame.send).not.toHaveBeenCalled()
    await expect(invoke(channels.snapshot, main)).resolves.toEqual(snapshot(3))
    expect(canLoad(main)).toBe(true)
    ack({ sender: main, senderFrame: retired }, { revision: 3 })
    ack({ sender: main, senderFrame: main.mainFrame }, { revision: -1 })
    expect(host.acknowledge).not.toHaveBeenCalled()
    ack({ sender: main, senderFrame: main.mainFrame }, { revision: 3 })
    expect(host.acknowledge).toHaveBeenCalledWith(1, { revision: 3 })
  })

  it('blocks only the failed document when the coordinator has already reset the graph', async () => {
    const main = open(1, `${renderer}local-index.html`, 'index').webContents
    const space = open(2, `${renderer}local-space.html`, 'space').webContents
    await invoke(channels.snapshot, main)
    await invoke(channels.snapshot, space)

    ports().recover(2)

    expect(host.command).not.toHaveBeenCalled()
    expect(host.recover).toHaveBeenCalledWith({ contents: space, reason: 'apply' })
    await expect(invoke(channels.snapshot, space)).rejects.toThrow('Untrusted')
    await expect(invoke(channels.snapshot, main)).resolves.toEqual(current)
    await expect(invoke(channels.command, main, statusRequest)).resolves.toMatchObject({
      status: { enabled: false }
    })
  })

  it.each(['gone', 'hung'] as const)(
    'revokes a %s companion while surviving windows reconcile without reloading',
    async (reason) => {
      const main = open(1, `${renderer}local-index.html`, 'index')
      const popout = open(2, `${renderer}local-popout.html`, 'popout')
      const unregistered = open(3, `${renderer}local-index.html`)
      unregistered.emit('unresponsive')
      expect(host.recover).not.toHaveBeenCalled()
      await invoke(channels.snapshot, main.webContents)
      await invoke(channels.snapshot, popout.webContents)
      const survivor = popout.webContents.mainFrame
      const installed = snapshot(2)
      host.command.mockImplementationOnce(async () => {
        current = installed
        ports().publish(installed)
        return statusResult()
      })

      if (reason === 'gone') {
        main.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
      } else {
        main.emit('unresponsive')
      }
      expect(host.command).toHaveBeenCalledWith({ action: 'reset' })
      expect(host.command.mock.invocationCallOrder[0]).toBeLessThan(
        host.recover.mock.invocationCallOrder[0] ?? 0
      )
      expect(host.recover).toHaveBeenCalledWith({ contents: main.webContents, reason })
      expect(ports().windows()).toEqual([{ id: 2, entry: 'popout' }])
      expect(main.webContents.mainFrame.send).not.toHaveBeenCalled()
      expect(survivor.send).toHaveBeenCalledWith(channels.snapshotChanged, installed)
      await expect(invoke(channels.snapshot, main.webContents)).rejects.toThrow('Untrusted')
      await expect(invoke(channels.snapshot, popout.webContents)).resolves.toEqual(installed)
      main.webContents.navigate(`${renderer}index.html`)
      await expect(
        invoke(channels.command, main.webContents, statusRequest)
      ).resolves.toMatchObject({
        status: { enabled: false }
      })
    }
  )
})

import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  type BrowserWindow,
  type MessageBoxOptions,
  type WebContents,
  type WebFrameMain
} from 'electron'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalModuleAck, LocalModuleSnapshot } from '../../shared/local-modules/artifacts'
import {
  LOCAL_MODULES_CHANNELS as channels,
  type LocalModuleCommand,
  type LocalModuleResult,
  type LocalModuleWindowStatus
} from '../../shared/local-modules/control'
import type { LocalModuleCoordinatorOptions } from './coordinator'
import { startLocalModules } from './desktop'
import { registerDesktopEntry, stopLocalModules } from './mode'
import type { installLocalModuleProtocol } from './module-protocol'

type Entry = NonNullable<LocalModuleWindowStatus['entry']>
type Request = { sender: Contents; senderFrame: Frame | null }
type Handler = (event: Request, payload?: unknown) => unknown

const host = vi.hoisted(() => ({
  appPath: '',
  invokes: new Map<string, Handler>(),
  events: new Map<string, Handler>(),
  coordinator: vi.fn<(options: LocalModuleCoordinatorOptions) => void>(),
  installProtocol: vi.fn<typeof installLocalModuleProtocol>(),
  command: vi.fn<(command: LocalModuleCommand) => Promise<LocalModuleResult>>(),
  snapshot: vi.fn<(id: number) => LocalModuleSnapshot>(),
  acknowledge: vi.fn<(id: number, ack: LocalModuleAck) => void>(),
  disconnect: vi.fn<(id: number) => void>(),
  disposeCoordinator: vi.fn(),
  stopCli: vi.fn(),
  serve:
    vi.fn<
      (
        profile: string,
        instance: string,
        command: (payload: unknown) => Promise<LocalModuleResult>
      ) => () => void
    >(),
  prompt: vi.fn<(owner: unknown, options?: MessageBoxOptions) => Promise<{ response: number }>>(),
  approvalOwner: vi.fn<() => Window | null>()
}))

vi.mock('electron', async () => {
  const events = await vi.importActual<{ EventEmitter: typeof EventEmitter }>('node:events')
  return {
    app: Object.assign(new events.EventEmitter(), {
      isPackaged: false,
      getAppPath: () => host.appPath
    }),
    dialog: { showMessageBox: host.prompt },
    ipcMain: {
      handle: (channel: string, handler: Handler) => host.invokes.set(channel, handler),
      on: (channel: string, handler: Handler) => host.events.set(channel, handler),
      removeHandler: (channel: string) => host.invokes.delete(channel),
      removeListener: (channel: string) => host.events.delete(channel)
    },
    session: { defaultSession: {}, fromPartition: (partition: string) => ({ partition }) }
  }
})
vi.mock('../ipc/ui', () => ({ getTrustedUIRendererWindow: host.approvalOwner }))
vi.mock('./cli-socket', () => ({ serveLocalModules: host.serve }))
vi.mock('./module-protocol', () => ({ installLocalModuleProtocol: host.installProtocol }))
vi.mock('../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string) => fallback
}))
vi.mock('./coordinator', () => ({
  createLocalModuleCoordinator: (options: LocalModuleCoordinatorOptions) => {
    host.coordinator(options)
    return {
      command: host.command,
      snapshot: host.snapshot,
      acknowledge: host.acknowledge,
      disconnect: host.disconnect,
      dispose: host.disposeCoordinator
    }
  }
}))

let renderer: string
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
  getType = () => this.type
  getURL = () => this.url
  forcefullyCrashRenderer = vi.fn()

  constructor(
    readonly id: number,
    readonly type: 'window' | 'webview' = 'window'
  ) {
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
  isDestroyed = () => false
  loadFile = vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined)

  constructor(readonly webContents: Contents) {
    super()
  }
}

function open(id: number, url: string, entry?: Entry): Window {
  const window = new Window(new Contents(id))
  app.emit('browser-window-created', {}, window)
  if (entry) {
    registerDesktopEntry(window as unknown as BrowserWindow, entry)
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
  let originalArgv: string[]

  function statusResult(): LocalModuleResult {
    return {
      status: {
        enabled: ports().enabled(),
        available: true,
        instance: ports().instance,
        revision: current.revision,
        bindings: [],
        windows: ports().windows()
      }
    }
  }

  beforeAll(() => {
    host.appPath = mkdtempSync(join(tmpdir(), 'Quirky Local Modules '))
    for (const [directory, names] of [
      ['local-modules', ['graph.json', 'compiler.cjs', 'styles.json']],
      ['renderer', ['local-index.html', 'local-popout.html', 'local-space.html']]
    ] as const) {
      const path = join(host.appPath, 'out', directory)
      mkdirSync(path, { recursive: true })
      for (const name of names) {
        writeFileSync(join(path, name), '')
      }
    }
    renderer = pathToFileURL(join(host.appPath, 'out', 'renderer', '/')).href
  })

  afterAll(() => {
    rmSync(host.appPath, { force: true, recursive: true })
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('ELECTRON_RENDERER_URL', undefined)
    originalArgv = process.argv
    process.argv = ['electron', host.appPath, '--local-modules']
    host.approvalOwner.mockReturnValue(null)
    host.serve.mockReturnValue(host.stopCli)
    current = snapshot(1)
    host.snapshot.mockImplementation(() => current)
    host.command.mockImplementation(async () => statusResult())
    startLocalModules(profile)
  })

  afterEach(() => {
    stopLocalModules()
    process.argv = originalArgv
    vi.unstubAllEnvs()
    vi.useRealTimers()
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
    const space = open(2, `${renderer}local-space.html`, 'space')
    await invoke(channels.snapshot, main)
    await invoke(channels.snapshot, space.webContents)

    ports().recover(2)

    expect(host.command).not.toHaveBeenCalled()
    expect(space.loadFile).not.toHaveBeenCalled()
    await expect(invoke(channels.snapshot, space.webContents)).rejects.toThrow('Untrusted')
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
      expect(host.command).not.toHaveBeenCalled()
      await invoke(channels.snapshot, main.webContents)
      await invoke(channels.snapshot, popout.webContents)
      const survivor = popout.webContents.mainFrame
      const installed = snapshot(2)
      let enabledDuringReset: boolean | undefined
      host.command.mockImplementationOnce(async () => {
        enabledDuringReset = ports().enabled()
        current = installed
        ports().publish(installed)
        return statusResult()
      })

      if (reason === 'gone') {
        main.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
      } else {
        vi.useFakeTimers()
        main.emit('unresponsive')
        expect(host.command).not.toHaveBeenCalled()
        vi.advanceTimersByTime(9_999)
        expect(host.command).not.toHaveBeenCalled()
        expect(main.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1)
      }
      expect(host.command).toHaveBeenCalledWith({ action: 'reset' })
      expect(enabledDuringReset).toBe(true)
      expect(main.webContents.forcefullyCrashRenderer).toHaveBeenCalledTimes(
        reason === 'hung' ? 1 : 0
      )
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

  it('does not crash or reset a companion that responds within the hang grace', async () => {
    vi.useFakeTimers()
    const main = open(1, `${renderer}local-index.html`, 'index')
    await invoke(channels.snapshot, main.webContents)

    main.emit('unresponsive')
    vi.advanceTimersByTime(9_999)
    main.emit('responsive')
    vi.advanceTimersByTime(60_000)

    expect(host.command).not.toHaveBeenCalled()
    expect(main.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled()
    expect(ports().windows()).toEqual([{ id: 1, entry: 'index' }])
    await expect(invoke(channels.snapshot, main.webContents)).resolves.toEqual(current)
  })

  it('ignores a replaced document hang timer and crashes only after a sustained hang', async () => {
    vi.useFakeTimers()
    const main = open(1, `${renderer}local-index.html`, 'index')
    await invoke(channels.snapshot, main.webContents)

    main.emit('unresponsive')
    vi.advanceTimersByTime(5_000)
    main.webContents.navigate(`${renderer}local-index.html`)
    await invoke(channels.snapshot, main.webContents)
    vi.advanceTimersByTime(60_000)
    expect(host.command).not.toHaveBeenCalled()
    expect(main.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled()
    expect(ports().windows()).toEqual([{ id: 1, entry: 'index' }])

    main.emit('unresponsive')
    vi.advanceTimersByTime(5_000)
    main.emit('unresponsive')
    vi.advanceTimersByTime(4_999)
    expect(main.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(host.command).toHaveBeenCalledExactlyOnceWith({ action: 'reset' })
    expect(main.webContents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(host.command).toHaveBeenCalledTimes(1)
    expect(main.webContents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending hang when the renderer is gone or the watcher is disposed', async () => {
    vi.useFakeTimers()
    const main = open(1, `${renderer}local-index.html`, 'index')
    const popout = open(2, `${renderer}local-popout.html`, 'popout')
    await invoke(channels.snapshot, main.webContents)
    await invoke(channels.snapshot, popout.webContents)

    main.emit('unresponsive')
    main.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    vi.advanceTimersByTime(60_000)
    expect(host.command).toHaveBeenCalledExactlyOnceWith({ action: 'reset' })
    expect(main.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled()

    popout.emit('unresponsive')
    stopLocalModules()
    vi.advanceTimersByTime(60_000)
    expect(host.command).toHaveBeenCalledTimes(1)
    expect(popout.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled()
  })

  it('loads stock if an auxiliary companion crashes before the first document commits', () => {
    const popout = open(1, 'about:blank', 'popout')
    popout.webContents.emit('did-start-navigation', {
      url: `${renderer}local-popout.html`,
      isMainFrame: true,
      isSameDocument: false
    })
    popout.webContents.emit('render-process-gone', {}, { reason: 'crashed' })

    expect(host.command).toHaveBeenCalledExactlyOnceWith({ action: 'reset' })
    expect(popout.loadFile).toHaveBeenCalledExactlyOnceWith(
      join(host.appPath, 'out', 'renderer', 'popout.html')
    )
  })

  it('releases the document on window closure without watching unrelated contents', async () => {
    const main = open(1, `${renderer}local-index.html`, 'index')
    const unrelated = open(2, `${renderer}local-index.html`)
    const guest = new Contents(3, 'webview')
    app.emit('web-contents-created', {}, guest)
    guest.navigate(`${renderer}local-index.html`)
    await invoke(channels.snapshot, main.webContents)

    expect(main.webContents.listenerCount('destroyed')).toBe(0)
    expect(unrelated.listenerCount('unresponsive')).toBe(0)
    for (const contents of [unrelated.webContents, guest]) {
      expect(contents.listenerCount('render-process-gone')).toBe(0)
      expect(contents.listenerCount('destroyed')).toBe(0)
    }

    main.emit('closed')
    expect(ports().windows()).toEqual([])
    expect(host.disconnect).toHaveBeenCalledExactlyOnceWith(1)
    await expect(invoke(channels.snapshot, main.webContents)).rejects.toThrow('Untrusted')
  })

  it('releases the CLI, IPC and observed windows when the quit owner disposes it', async () => {
    const main = open(1, `${renderer}local-index.html`, 'index')
    await invoke(channels.snapshot, main.webContents)

    // A desktop service must not listen to app quit events independently of their owner.
    app.emit('before-quit', { defaultPrevented: true })
    app.emit('will-quit')
    expect(host.stopCli).not.toHaveBeenCalled()
    expect(ports().windows()).toEqual([{ id: 1, entry: 'index' }])

    stopLocalModules()
    expect(host.stopCli).toHaveBeenCalledOnce()
    expect(host.disposeCoordinator).toHaveBeenCalledOnce()
    expect(host.disconnect).toHaveBeenCalledExactlyOnceWith(1)
    expect(host.events.has(channels.acknowledge)).toBe(false)
    await expect(invoke(channels.command, main.webContents, statusRequest)).rejects.toThrow(
      'IPC not installed'
    )
    await expect(invoke(channels.snapshot, main.webContents)).rejects.toThrow('IPC not installed')

    main.emit('unresponsive')
    expect(host.command).not.toHaveBeenCalled()
  })
})

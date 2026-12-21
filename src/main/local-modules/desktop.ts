import {
  ipcMain,
  session,
  type BrowserWindow,
  type Event,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
  type WebFrameMain
} from 'electron'
import { pathToFileURL } from 'node:url'
import {
  LocalModuleAckSchema,
  type LocalModuleSnapshot
} from '../../shared/local-modules/artifacts'
import {
  LOCAL_MODULES_CHANNELS as channels,
  LocalModuleCommandSchema,
  type LocalModuleResult,
  type LocalModuleWindowStatus
} from '../../shared/local-modules/control'
import { createRendererHangWatch } from '../chat-plugin/chat-release-recovery'
import { getTrustedUIRendererWindow } from '../ipc/ui'
import { quitTeardownStartGate } from '../quit-teardown-start-gate'
import { isRendererDocumentNavigation } from '../window/renderer-document-navigation'
import { serveLocalModules } from './cli-socket'
import { createLocalModuleCoordinator } from './coordinator'
import {
  createGuardedBootExecutor,
  createWindowSafetyCheck,
  type BootFailure
} from './guarded-boot'
import { createDevWebRoute } from './dev-web/dev-web-route'
import { createDesktopIsolatedBuildDeps } from './isolated-build-host'
import {
  createModuleMode,
  desktopEntryPath,
  isLocalModulesAvailable,
  LOCAL_MODULE_AUXILIARY_PARTITIONS,
  registeredDesktopEntry,
  checkpointDesktopWindows,
  inspectDesktopWindows,
  isDesktopWindowOpen,
  recoverDesktopWindowsToStock,
  reloadDesktopWindows
} from './mode'
import { installLocalModuleProtocol } from './module-protocol'
import { approveLocalModuleActivation, approveLocalModuleSource } from './native-approval'

type DesktopEntry = NonNullable<LocalModuleWindowStatus['entry']>
type ConnectedDocument = { contents: WebContents; frame: WebFrameMain; entry: DesktopEntry }
type RendererFailure = { contents: WebContents; reason: 'gone' | 'hung' | 'apply' }
type BootWatch = { windows: ReadonlySet<number>; failures: BootFailure[] }

// Matches the chat release hang grace: a transient stall must not crash the companion or drop approvals.
const COMPANION_HANG_THRESHOLD_MS = 10_000

function isLiveMainFrame(contents: WebContents, frame: WebFrameMain | null): frame is WebFrameMain {
  return (
    frame !== null &&
    !contents.isDestroyed() &&
    contents.getType() === 'window' &&
    !frame.isDestroyed() &&
    !frame.detached &&
    frame === contents.mainFrame
  )
}

export function startLocalModules(profileDirectory: string): void {
  if (quitTeardownStartGate.hasStarted()) {
    return
  }
  const localBuildInstance = process.env.QUIRKY_LOCAL_BUILD_INSTANCE
  // an isolated build is named before launch so its local CLI can target it explicitly
  const instance =
    localBuildInstance && /^localbuild-[a-f0-9]{12}$/u.test(localBuildInstance)
      ? localBuildInstance
      : `desktop-${process.pid}`
  const fileUrl = (fileName: string): string => pathToFileURL(desktopEntryPath(fileName)).href
  const stockIndex = fileUrl('index.html')
  const companion = {
    index: fileUrl('local-index.html'),
    popout: fileUrl('local-popout.html'),
    space: fileUrl('local-space.html')
  }
  const connected = new Map<number, ConnectedDocument>()
  const failedDocuments = new Set<number>()
  const bootWatches = new Set<BootWatch>()
  let stopCli: (() => void) | undefined

  const mode = createModuleMode(profileDirectory, reset, { watchWindow, dispose })
  const coordinator = createLocalModuleCoordinator({
    instance,
    enabled: mode.enabled,
    available: isLocalModulesAvailable,
    mode: mode.mode,
    approve: (root, selection, ids, impacted) =>
      approveLocalModuleSource(getTrustedUIRendererWindow(), {
        instance,
        profileDirectory,
        root,
        selection,
        ids,
        impacted
      }),
    publish,
    windows: () => Array.from(connected, ([id, { entry }]) => ({ id, entry })),
    recover: (windowId) => {
      const document = windowId === undefined ? undefined : connected.get(windowId)
      recover(document && { contents: document.contents, reason: 'apply' })
    },
    consent: (plan) => approveLocalModuleActivation(getTrustedUIRendererWindow(), instance, plan),
    reboot: (entries) => {
      const affected = [...connected].filter(([, { entry }]) => entry && entries.includes(entry))
      // a vetoed reload keeps the window and its drafts; it loads installed code on its next reload
      reloadDesktopWindows(affected.map(([id]) => id)).catch((error: unknown) =>
        console.warn(
          '[local modules] a window kept removed local code after a vetoed reload',
          error
        )
      )
    },
    safety: (plan) => safety(plan),
    executors: {
      'reload-windows': (execution) => guardedBoot(execution),
      'replace-service': ({ commit }) => commit(),
      'isolated-build': (execution) => isolatedBuildRoute(execution)
    }
  })
  const isolatedBuilds = new AbortController()
  const reportIsolatedBuild = (line: string): void =>
    console.info(`[local modules] isolated build: ${line}`)
  const isolatedBuildRoute = createDevWebRoute({
    isolatedBuild: createDesktopIsolatedBuildDeps({
      coordinatorSourceRoot: (bindingId) => coordinator.sourceRoot(bindingId),
      signal: isolatedBuilds.signal,
      report: reportIsolatedBuild
    }),
    hostId: instance,
    hostCapabilities: () => [],
    signal: isolatedBuilds.signal,
    report: reportIsolatedBuild
  })
  const safety = createWindowSafetyCheck({
    windowStatus: () => coordinator.windowStatus(),
    inspect: inspectDesktopWindows
  })
  const guardedBoot = createGuardedBootExecutor({
    windowStatus: () => coordinator.windowStatus(),
    checkpoint: checkpointDesktopWindows,
    reload: reloadDesktopWindows,
    isWindowOpen: isDesktopWindowOpen,
    observe(windowIds) {
      const watch: BootWatch = { windows: new Set(windowIds), failures: [] }
      bootWatches.add(watch)
      return { failures: () => watch.failures, dispose: () => bootWatches.delete(watch) }
    },
    recover(windowIds) {
      for (const id of windowIds) {
        failedDocuments.add(id)
        disconnect(id)
      }
      recoverDesktopWindowsToStock(windowIds)
    }
  })

  /** Hands a boot failure to the guarded attempt watching this window, if any. */
  function observeBootFailure(windowId: number, revision: number, error: string): boolean {
    let observed = false
    for (const watch of bootWatches) {
      if (watch.windows.has(windowId)) {
        watch.failures.push({ windowId, revision, error })
        observed = true
      }
    }
    return observed
  }

  function companionEntry(contents: WebContents, url: string): DesktopEntry | undefined {
    const entry = registeredDesktopEntry(contents)
    return entry && isRendererDocumentNavigation(companion[entry], url) ? entry : undefined
  }

  function localFrameEntry(contents: WebContents, frame: WebFrameMain): DesktopEntry | undefined {
    // Companion survivors can acknowledge the installed snapshot after mode is disabled.
    if (failedDocuments.has(contents.id)) {
      return undefined
    }
    const entry = companionEntry(contents, frame.url)
    return entry && isRendererDocumentNavigation(companion[entry], contents.getURL())
      ? entry
      : undefined
  }

  function disconnect(id: number): void {
    if (connected.delete(id)) {
      coordinator.disconnect(id)
    }
  }

  async function reset(): Promise<void> {
    const { status } = await coordinator.command({ action: 'reset' })
    if (status.error) {
      throw new Error(status.error)
    }
  }

  function recover(failure?: RendererFailure): void {
    if (failure) {
      const id = failure.contents.id
      if (failure.reason !== 'apply') {
        observeBootFailure(
          id,
          Number.MAX_SAFE_INTEGER,
          failure.reason === 'gone'
            ? 'The window renderer exited while starting the new code.'
            : 'The window stopped responding while starting the new code.'
        )
      }
      failedDocuments.add(id)
      disconnect(id)
      if (failure.reason !== 'apply') {
        // A process failure invalidates approval and build epochs before stock recovery.
        void reset().catch((error: unknown) => {
          console.error('[local modules] Recovery reset failed', error)
        })
      }
    }
    try {
      mode.recover(failure)
    } catch (error) {
      console.error('[local modules] Could not recover the stock renderer', error)
    }
  }

  function publish(snapshot: LocalModuleSnapshot): void {
    for (const [id, { contents, frame }] of connected) {
      try {
        if (isLiveMainFrame(contents, frame) && localFrameEntry(contents, frame)) {
          frame.send(channels.snapshotChanged, snapshot)
          continue
        }
      } catch {
        // Electron can retire the target frame during delivery.
      }
      disconnect(id)
    }
  }

  function watchWindow(window: BrowserWindow, contents: WebContents) {
    const id = contents.id
    let loadingCompanion = false
    let committedCompanion = false
    let closing = false
    const hangWatch = createRendererHangWatch({
      thresholdMs: COMPANION_HANG_THRESHOLD_MS,
      onHung: () => {
        if (closing || !(loadingCompanion || committedCompanion || connected.has(id))) {
          return
        }
        loadingCompanion = false
        committedCompanion = false
        recover({ contents, reason: 'hung' })
      }
    })

    function onNavigationStart(url: string): void {
      hangWatch.responsive()
      loadingCompanion = companionEntry(contents, url) !== undefined
    }

    function onNavigation(_navigation: Event, url: string): void {
      hangWatch.responsive()
      loadingCompanion = false
      committedCompanion = companionEntry(contents, url) !== undefined
      failedDocuments.delete(id)
      // A blocked navigation leaves the old document alive; release its lease only when replaced.
      disconnect(id)
    }

    function onStopLoading(): void {
      loadingCompanion = false
    }

    function onClose(event: Event): void {
      closing = true
      queueMicrotask(() => {
        if (event.defaultPrevented) {
          closing = false
        }
      })
    }

    function onUnloadPrevented(): void {
      closing = false
    }

    function onRendererGone(): void {
      const wasCompanion = loadingCompanion || committedCompanion || connected.has(id)
      hangWatch.responsive()
      loadingCompanion = false
      committedCompanion = false
      if (wasCompanion && !closing) {
        recover({ contents, reason: 'gone' })
      } else {
        disconnect(id)
      }
    }

    function onUnresponsive(): void {
      if ((loadingCompanion || committedCompanion || connected.has(id)) && !closing) {
        hangWatch.unresponsive()
      }
    }

    function dispose(): void {
      hangWatch.dispose()
      disconnect(id)
      failedDocuments.delete(id)
      window.removeListener('close', onClose)
      window.removeListener('unresponsive', onUnresponsive)
      window.removeListener('responsive', hangWatch.responsive)
      contents.removeListener('did-navigate', onNavigation)
      contents.removeListener('did-stop-loading', onStopLoading)
      contents.removeListener('will-prevent-unload', onUnloadPrevented)
      contents.removeListener('render-process-gone', onRendererGone)
    }

    window.on('close', onClose)
    window.on('unresponsive', onUnresponsive)
    window.on('responsive', hangWatch.responsive)
    contents.on('did-navigate', onNavigation)
    contents.on('did-stop-loading', onStopLoading)
    contents.on('will-prevent-unload', onUnloadPrevented)
    contents.on('render-process-gone', onRendererGone)
    return { onNavigationStart, dispose }
  }

  async function command(request: unknown): Promise<LocalModuleResult> {
    const parsed = LocalModuleCommandSchema.safeParse(request)
    if (!parsed.success) {
      throw new Error('Invalid local modules command')
    }
    return coordinator.command(parsed.data)
  }

  function acknowledge({ sender, senderFrame }: IpcMainEvent, payload: unknown): void {
    const document = connected.get(sender.id)
    if (
      !document ||
      document.contents !== sender ||
      document.frame !== senderFrame ||
      !isLiveMainFrame(sender, senderFrame) ||
      !localFrameEntry(sender, senderFrame)
    ) {
      return
    }
    const ack = LocalModuleAckSchema.safeParse(payload)
    if (!ack.success) {
      return
    }
    const { revision, error, deferred } = ack.data
    // a guarded boot restores its own candidate; ordinary recovery would clear every binding
    if (error !== undefined && !deferred && observeBootFailure(sender.id, revision, error)) {
      return
    }
    coordinator.acknowledge(sender.id, ack.data)
  }

  if (isLocalModulesAvailable()) {
    // Chromium captures registered protocol factories when the document commits, before snapshot IPC.
    installLocalModuleProtocol(
      [
        { session: session.defaultSession, entry: 'index' },
        {
          session: session.fromPartition(LOCAL_MODULE_AUXILIARY_PARTITIONS.popout),
          entry: 'popout'
        },
        {
          session: session.fromPartition(LOCAL_MODULE_AUXILIARY_PARTITIONS.space),
          entry: 'space'
        }
      ],
      (contents, frame, entry) => {
        const document = connected.get(contents.id)
        return (
          document?.contents === contents &&
          document.frame === frame &&
          document.entry === entry &&
          isLiveMainFrame(contents, frame) &&
          localFrameEntry(contents, frame) === entry
        )
      }
    )
  }

  ipcMain.handle(
    channels.command,
    ({ sender, senderFrame }: IpcMainInvokeEvent, request: unknown) => {
      if (
        !isLiveMainFrame(sender, senderFrame) ||
        registeredDesktopEntry(sender) !== 'index' ||
        (localFrameEntry(sender, senderFrame) !== 'index' &&
          !(
            isRendererDocumentNavigation(stockIndex, senderFrame.url) &&
            isRendererDocumentNavigation(stockIndex, sender.getURL())
          ))
      ) {
        throw new Error('Untrusted local modules command')
      }
      return command(request)
    }
  )
  ipcMain.handle(channels.snapshot, ({ sender, senderFrame }: IpcMainInvokeEvent) => {
    if (!isLiveMainFrame(sender, senderFrame)) {
      throw new Error('Untrusted local modules snapshot')
    }
    const entry = localFrameEntry(sender, senderFrame)
    if (!entry) {
      throw new Error('Untrusted local modules snapshot')
    }
    if (connected.get(sender.id)?.frame !== senderFrame) {
      disconnect(sender.id)
      connected.set(sender.id, { contents: sender, frame: senderFrame, entry })
    }
    return coordinator.snapshot(sender.id)
  })
  ipcMain.on(channels.acknowledge, acknowledge)

  try {
    stopCli = serveLocalModules(profileDirectory, instance, command)
  } catch (error) {
    console.warn('[local modules] Could not start CLI endpoint', error)
  }

  function dispose(): void {
    isolatedBuilds.abort()
    stopCli?.()
    ipcMain.removeHandler(channels.command)
    ipcMain.removeHandler(channels.snapshot)
    ipcMain.removeListener(channels.acknowledge, acknowledge)
    coordinator.dispose()
  }
}

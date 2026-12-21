import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, dialog, type BrowserWindow, type MessageBoxOptions, type WebContents } from 'electron'
import { LOCAL_MODULES_STOCK_ENTRY_ARGUMENT } from '../../shared/local-modules/control'
import { translateMain } from '../i18n/main-i18n'
import { mainWindowLoadErrorCode } from '../window/main-window-load-error-code'
import { isRendererDocumentNavigation } from '../window/renderer-document-navigation'
import { checkLocalModuleTransition, type LocalModuleTransitionScope } from './transition'

const STOCK_ENTRIES = ['index', 'popout', 'space'] as const
type DesktopEntry = (typeof STOCK_ENTRIES)[number]

export const LOCAL_MODULE_AUXILIARY_PARTITIONS = {
  popout: 'quirky-dashboard-popout',
  space: 'quirky-workspace-space-window'
} as const

type DesktopWindow = {
  window: BrowserWindow
  contents: WebContents
  entry: DesktopEntry
  beforeReload?: () => void
  dispose(): void
  navigation: number
  localLoad?: Promise<void>
  recoveryLoad?: Promise<void>
}

type RendererFailure = { contents: WebContents; reason: 'gone' | 'hung' | 'apply' }

type WatchWindow = (
  window: BrowserWindow,
  contents: WebContents
) => { onNavigationStart(url: string): void; dispose(): void }

type DesktopLifecycle = { watchWindow: WatchWindow; dispose(): void }

type ActiveTransition = { request: AbortController; enabling: boolean; loading: boolean }

type ModuleMode = {
  enabled(): boolean
  mode(enabled: boolean): Promise<void>
  recover(failure?: RendererFailure): void
  dispose(): void
  recoverLoad(target: DesktopWindow): Promise<void> | undefined
  resetFromMenu(): Promise<void>
  watchWindow?: WatchWindow
}

const desktopWindows = new Map<WebContents, DesktopWindow>()
let activeMode: ModuleMode | undefined

function usesDevServer(): boolean {
  return !app.isPackaged && Boolean(process.env.ELECTRON_RENDERER_URL)
}

export function desktopEntryPath(fileName: string): string {
  return join(app.getAppPath(), 'out', 'renderer', fileName)
}

export function isLocalModulesAvailable(): boolean {
  if (usesDevServer()) {
    return false
  }
  const payload = app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'out', 'local-modules')
    : join(app.getAppPath(), 'out', 'local-modules')
  return (
    existsSync(join(payload, 'graph.json')) &&
    existsSync(join(payload, 'compiler.cjs')) &&
    existsSync(join(payload, 'styles.json')) &&
    STOCK_ENTRIES.every((entry) => existsSync(desktopEntryPath(`local-${entry}.html`)))
  )
}

export function desktopEntry(fileName: string): string {
  if (activeMode?.enabled() && STOCK_ENTRIES.some((entry) => `${entry}.html` === fileName)) {
    return `local-${fileName}`
  }
  return fileName
}

export function desktopEntryArguments(entry: DesktopEntry): string[] {
  if (!activeMode || usesDevServer()) {
    return []
  }
  const url = pathToFileURL(desktopEntryPath(`${entry}.html`)).href
  return [`${LOCAL_MODULES_STOCK_ENTRY_ARGUMENT}${url}`]
}

export function registerDesktopEntry(
  window: BrowserWindow,
  entry: DesktopEntry,
  beforeReload?: () => void
): void {
  const mode = activeMode
  if (!mode || usesDevServer()) {
    return
  }
  const contents = window.webContents
  const observer = mode.watchWindow?.(window, contents)
  const target: DesktopWindow = { window, contents, entry, beforeReload, dispose, navigation: 0 }

  function onNavigationStart(
    event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void {
    if (event.isMainFrame && !event.isSameDocument) {
      target.navigation += 1
      observer?.onNavigationStart(event.url)
    }
  }

  function dispose(): void {
    desktopWindows.delete(contents)
    window.removeListener('closed', dispose)
    contents.removeListener('did-start-navigation', onNavigationStart)
    observer?.dispose()
  }

  desktopWindows.set(contents, target)
  contents.on('did-start-navigation', onNavigationStart)
  // BrowserWindow owns the contents; retire both observers from the same close listener.
  window.once('closed', dispose)
}

export function registeredDesktopEntry(contents: WebContents): DesktopEntry | undefined {
  return desktopWindows.get(contents)?.entry
}

function entryName(entry: DesktopEntry, local: boolean): string {
  return `${local ? 'local-' : ''}${entry}.html`
}

function hasEntry(target: DesktopWindow, local: boolean): boolean {
  const url = pathToFileURL(desktopEntryPath(entryName(target.entry, local))).href
  return isRendererDocumentNavigation(url, target.contents.getURL())
}

function isLive({ window, contents }: DesktopWindow): boolean {
  return !window.isDestroyed() && !contents.isDestroyed()
}

function loadEntry(target: DesktopWindow, fileName: string): Promise<void> {
  const load = target.window.loadFile(desktopEntryPath(fileName))
  if (fileName.startsWith('local-')) {
    target.localLoad = load
    const clear = (): void => {
      if (target.localLoad === load) {
        target.localLoad = undefined
      }
    }
    void load.then(clear, clear)
  }
  return load
}

function liveTargetsById(windowIds: readonly number[]): DesktopWindow[] {
  const wanted = new Set(windowIds)
  return [...desktopWindows.values()].filter(
    (target) => isLive(target) && wanted.has(target.contents.id)
  )
}

export function isDesktopWindowOpen(windowId: number): boolean {
  return liveTargetsById([windowId]).length > 0
}

/** Asks the given windows (by web contents id) what would be lost; empty means nothing blocks. */
export async function inspectDesktopWindows(
  windowIds: readonly number[],
  scope?: LocalModuleTransitionScope
): Promise<string[]> {
  const windows = liveTargetsById(windowIds).map(({ window }) => window)
  try {
    await checkLocalModuleTransition(windows, 'inspect', scope)
    return []
  } catch (error) {
    return (error instanceof Error ? error.message : String(error)).split('\n')
  }
}

/** Checkpoints the given windows and holds their input; the returned release must be called. */
export function checkpointDesktopWindows(windowIds: readonly number[]): Promise<() => void> {
  return checkLocalModuleTransition(
    liveTargetsById(windowIds).map(({ window }) => window),
    'checkpoint'
  )
}

/**
 * Clears every binding and loads the installed renderer in the given windows once; a window that
 * vetoes the unload keeps its document.
 */
export function recoverDesktopWindowsToStock(windowIds: readonly number[]): void {
  const mode = activeMode
  // the first recovery clears bindings and selects stock; later windows only load stock
  for (const target of mode?.enabled() ? liveTargetsById(windowIds) : []) {
    if (!mode?.recoverLoad(target)) {
      startStockLoad(target)
    }
  }
}

/** Reloads only the given windows onto the local entry, with the unload guard mode switching uses. */
export async function reloadDesktopWindows(windowIds: readonly number[]): Promise<void> {
  await Promise.all(liveTargetsById(windowIds).map((target) => loadGuarded(target, true)))
}

export function loadDesktopEntry(
  window: BrowserWindow,
  stockFile: string,
  stockPath: string
): Promise<void> {
  const mode = activeMode
  const target = desktopWindows.get(window.webContents)
  if (!mode || !target) {
    return window.loadFile(stockPath)
  }
  const fileName = desktopEntry(stockFile)
  if (fileName === stockFile) {
    return loadEntry(target, fileName)
  }
  const startingWithoutDocument =
    target.contents.isCrashed() || (!hasEntry(target, false) && !hasEntry(target, true))
  const load = loadEntry(target, fileName)
  if (!startingWithoutDocument) {
    return load
  }
  return load.catch((error: unknown) => {
    const code = mainWindowLoadErrorCode(error)
    if (code !== 'ERR_ABORTED' && isLive(target) && activeMode === mode) {
      const recovery = mode.recoverLoad(target)
      if (recovery) {
        console.warn(`[local-modules] Companion renderer load failed (${code}); loading stock`)
        return recovery
      }
    }
    throw error
  })
}

async function confirm(
  options: Pick<MessageBoxOptions, 'message' | 'detail' | 'type'>,
  action: string,
  signal: AbortSignal
): Promise<boolean> {
  let parent: BrowserWindow | undefined
  for (const target of desktopWindows.values()) {
    if (
      target.entry === 'index' &&
      isLive(target) &&
      target.window.isVisible() &&
      !target.window.isMinimized()
    ) {
      parent = target.window
      break
    }
  }
  const box: MessageBoxOptions = {
    ...options,
    buttons: [translateMain('common.cancel', 'Cancel'), action],
    defaultId: 0,
    cancelId: 0,
    signal
  }
  const { response } = parent
    ? await dialog.showMessageBox(parent, box)
    : await dialog.showMessageBox(box)
  return !signal.aborted && response === 1
}

function confirmMode(enabled: boolean, signal: AbortSignal): Promise<boolean> {
  return confirm(
    {
      type: 'question',
      message: enabled
        ? translateMain('localModules.enableTitle', 'Enable Local Modules?')
        : translateMain('localModules.disableTitle', 'Disable Local Modules?'),
      detail: enabled
        ? translateMain(
            'localModules.enableDetail',
            'Quirky will reload its open windows. Each source still needs your approval before its code can run.'
          )
        : translateMain(
            'localModules.disableDetail',
            'Quirky will clear local module bindings and approvals, then reload its open windows with the installed renderer.'
          )
    },
    enabled
      ? translateMain('localModules.enableAction', 'Enable and Reload')
      : translateMain('localModules.disableAction', 'Disable and Reload'),
    signal
  )
}

function reportRecoveryFailure(error: unknown): void {
  console.error('[local-modules] Could not complete stock renderer recovery', error)
}

function loadGuarded(target: DesktopWindow, local: boolean): Promise<void> {
  const { promise, reject } = Promise.withResolvers<never>()
  const veto = (): void => {
    reject(new Error('A Quirky window could not unload safely. Save your work and retry.'))
  }
  const { contents } = target
  contents.once('will-prevent-unload', veto)
  target.beforeReload?.()
  return Promise.race([loadEntry(target, entryName(target.entry, local)), promise]).finally(() => {
    contents.off('will-prevent-unload', veto)
  })
}

function startStockLoad(target: DesktopWindow, force = false): void {
  const { contents } = target
  const allowUnload = (event: Electron.Event): void => event.preventDefault()
  if (force) {
    contents.once('will-prevent-unload', allowUnload)
  }
  target.beforeReload?.()
  const load = loadEntry(target, entryName(target.entry, false))
  target.recoveryLoad = load
  const clear = (): void => {
    if (force) {
      contents.off('will-prevent-unload', allowUnload)
    }
    if (target.recoveryLoad === load) {
      target.recoveryLoad = undefined
    }
  }
  void load.then(clear, (error: unknown) => {
    clear()
    if (mainWindowLoadErrorCode(error) !== 'ERR_ABORTED') {
      reportRecoveryFailure(error)
    }
  })
}

export function canResetLocalModulesFromMenu(): boolean {
  if (!activeMode) {
    return false
  }
  if (activeMode.enabled()) {
    return true
  }
  for (const target of desktopWindows.values()) {
    if (isLive(target) && hasEntry(target, true)) {
      return true
    }
  }
  return isLocalModulesAvailable()
}

export function resetLocalModulesFromMenu(): void {
  void activeMode?.resetFromMenu().catch(reportRecoveryFailure)
}

export function stopLocalModules(): void {
  activeMode?.dispose()
}

export function createModuleMode(
  _profileDirectory: string,
  reset: () => Promise<void>,
  desktop?: DesktopLifecycle
): ModuleMode {
  const forceStock = process.argv.includes('--no-local-modules')
  const wantsLocal = !forceStock && process.argv.includes('--local-modules')
  let enabled = wantsLocal && isLocalModulesAvailable()
  let transition: ActiveTransition | undefined
  let resetPrompt: AbortController | undefined

  const selectStock = (): void => {
    enabled = false
    transition?.request.abort(new Error('Quirky is recovering the installed renderer.'))
  }

  const controller: ModuleMode = {
    watchWindow: desktop?.watchWindow,
    enabled: () => enabled,
    async mode(next) {
      if (transition || resetPrompt) {
        if (!next && !enabled && transition?.enabling && !transition.loading && !resetPrompt) {
          transition.request.abort(new Error('The Local Modules switch was canceled.'))
          return
        }
        throw new Error('A Local Modules switch is already in progress.')
      }
      if (next && (forceStock || !isLocalModulesAvailable())) {
        throw new Error(
          forceStock
            ? 'Quirky was launched with --no-local-modules. Restart without that flag to enable Local Modules.'
            : 'This build does not include the Local Modules renderer.'
        )
      }
      const transitions: { target: DesktopWindow; navigation: number }[] = []
      const changed: DesktopWindow[] = []
      for (const target of desktopWindows.values()) {
        if (isLive(target)) {
          transitions.push({ target, navigation: target.navigation })
          if (!hasEntry(target, next)) {
            changed.push(target)
          }
        }
      }
      if (enabled === next && changed.length === 0) {
        return
      }
      const request = new AbortController()
      const operation: ActiveTransition = { request, enabling: next, loading: false }
      transition = operation
      const assertCurrent = (): void => {
        request.signal.throwIfAborted()
        if (
          transitions.length !== desktopWindows.size ||
          transitions.some(
            ({ target, navigation }) =>
              !isLive(target) ||
              target.navigation !== navigation ||
              target.contents.isLoadingMainFrame() ||
              target.contents.isCrashed()
          )
        ) {
          throw new Error(
            'A Quirky window changed while preparing the switch. Wait for it to finish loading, then retry.'
          )
        }
      }
      let release: (() => void) | undefined
      try {
        const windows = transitions.map(({ target }) => target.window)
        assertCurrent()
        await checkLocalModuleTransition(windows, 'inspect')
        assertCurrent()
        if (!(await confirmMode(next, request.signal))) {
          request.signal.throwIfAborted()
          throw new Error('The Local Modules switch was canceled.')
        }
        assertCurrent()
        release = await checkLocalModuleTransition(windows, 'checkpoint')
        assertCurrent()
        if (next && !isLocalModulesAvailable()) {
          throw new Error('The Local Modules renderer is no longer available.')
        }
        if (!next) {
          await reset()
          assertCurrent()
        }
        enabled = next
        operation.loading = true
        const results = await Promise.allSettled(changed.map((target) => loadGuarded(target, next)))
        request.signal.throwIfAborted()
        const failure = results.find((result) => result.status === 'rejected')
        if (failure) {
          if (next) {
            // An attachment may have been approved while the windows were loading.
            enabled = false
            void reset().catch(reportRecoveryFailure)
          }
          throw failure.reason instanceof Error
            ? failure.reason
            : new Error('Could not switch the Quirky renderer.')
        }
      } finally {
        transition = undefined
        release?.()
      }
    },
    recover(failure) {
      selectStock()
      // An apply failure can still leave a live document with unsaved work.
      if (!failure || failure.reason === 'apply') {
        return
      }
      const target = desktopWindows.get(failure.contents)
      if (!target || !isLive(target)) {
        return
      }
      if (failure.reason === 'hung') {
        target.contents.forcefullyCrashRenderer()
      }
      // The main-window watchdog owns its crash reload and will select stock now.
      if (target.entry !== 'index') {
        startStockLoad(target)
      }
    },
    recoverLoad(target) {
      if (enabled && !target.recoveryLoad) {
        void reset().catch(reportRecoveryFailure)
        selectStock()
        startStockLoad(target)
      }
      return target.recoveryLoad
    },
    async resetFromMenu() {
      if (resetPrompt) {
        return
      }
      const request = new AbortController()
      resetPrompt = request
      if (transition && !transition.loading) {
        transition.request.abort(
          new Error('The Local Modules switch was canceled by native recovery.')
        )
      }
      try {
        const approved = await confirm(
          {
            type: 'warning',
            message: translateMain('localModules.resetTitle', 'Reset Local Modules?'),
            detail: translateMain(
              'localModules.resetDetail',
              'Quirky will clear local module approvals and load the installed renderer. Unsaved work in its windows may be lost.'
            )
          },
          translateMain('localModules.resetAction', 'Reset and Load Stock'),
          request.signal
        )
        if (approved) {
          const resetting = reset()
          selectStock()
          for (const target of desktopWindows.values()) {
            if (
              isLive(target) &&
              !target.recoveryLoad &&
              (target.localLoad || hasEntry(target, true))
            ) {
              startStockLoad(target, true)
            }
          }
          await resetting
        }
      } finally {
        resetPrompt = undefined
      }
    },
    dispose() {
      if (activeMode === controller) {
        activeMode = undefined
        for (const target of desktopWindows.values()) {
          target.dispose()
        }
        enabled = false
        transition?.request.abort()
        resetPrompt?.abort()
        desktop?.dispose()
      }
    }
  }
  activeMode = controller
  return controller
}
